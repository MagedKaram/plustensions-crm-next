import Link from 'next/link';
import { InvoiceActions } from './actions';
import { Shell } from './components/Shell';
import { query } from '@/lib/db';
import { publicErrorMessage } from '@/lib/errors';
import {
  CRM_TIME_ZONE,
  daysOverdueExpression,
  effectiveDueDateExpression,
  invoiceDateExpression,
  invoiceNumberSortExpression,
  invoiceOptionalColumns,
  noEmailExpression,
  maxCustomerReminders,
  overdueExpression,
} from '@/lib/schema';
import type { DbTimestamp, Invoice } from '@/lib/types';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{ status?: string; search?: string; customer?: string; delivery?: string; page?: string; pageSize?: string }>;

type DeliveryFilter = 'all' | 'emailed' | 'no_email';

type Stats = {
  total: string;
  pending: string;
  paid: string;
  pending_amount: string;
  paid_amount: string;
  pending_no_email: string;
  overdue: string;
  overdue_amount: string;
  overdue_no_email: string;
};
const EMPTY_STATS: Stats = {
  total: '0',
  pending: '0',
  paid: '0',
  pending_amount: '0',
  paid_amount: '0',
  pending_no_email: '0',
  overdue: '0',
  overdue_amount: '0',
  overdue_no_email: '0',
};
type StatusStat = { status: string; count: string; amount: string };
type MonthStat = { month: string; total_amount: string; invoice_count: string };
type CountRow = { count: string };
type CustomerOption = { customer_code: string; customer_name: string | null };

function money(value: string | number | null, currency = 'EUR') {
  return `${currency} ${Number(value || 0).toFixed(2)}`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * Calendar date (DATE column) as dd-mm-yyyy, with no time-zone conversion.
 * Prefer selecting to_char(col, 'YYYY-MM-DD'); a Date here is node-pg's parse of a
 * DATE (local midnight), so its local parts are the calendar day.
 */
function dateOnly(value: DbTimestamp | null | undefined) {
  if (!value) return '—';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '—';
    return `${pad2(value.getDate())}-${pad2(value.getMonth() + 1)}-${value.getFullYear()}`;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : '—';
}

const dateTimeFormat = new Intl.DateTimeFormat('nl-NL', {
  timeZone: CRM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Point in time (timestamptz) as dd-mm-yyyy HH:mm in Europe/Amsterdam. */
function dateTime(value: DbTimestamp | null | undefined) {
  if (!value) return '—';
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  const parts = Object.fromEntries(dateTimeFormat.formatToParts(parsed).map((part) => [part.type, part.value]));
  return `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}`;
}

function paymentStatus(invoice: Invoice) {
  const isPaid = String(invoice.status || '').toLowerCase() === 'paid';
  if (invoice.mollie_checkout) {
    return <a href={invoice.mollie_checkout} target="_blank" rel="noopener">Mollie link</a>;
  }
  // no_email first: these invoices were saved without a customer e-mail, so no
  // payment link was ever sent by e-mail. "paid" can mean paid upfront (v41 saves
  // paid-upfront invoices without e-mail too) or marked paid later in the CRM.
  if (invoice.no_email) {
    return <span className="muted">{isPaid ? 'Paid (no email)' : 'No link (no email)'}</span>;
  }
  if (isPaid) return <span className="muted">Paid upfront</span>;
  return <span className="badge failed">Missing link</span>;
}

function optionalColumn(enabled: boolean, column: string, fallback: string, alias = column) {
  return enabled ? column : `${fallback} AS ${alias}`;
}

function deliveryValue(value: string | undefined): DeliveryFilter {
  return value === 'emailed' || value === 'no_email' ? value : 'all';
}

function pageSizeValue(value: string | undefined) {
  const size = Number(value || 10);
  return [10, 20, 50].includes(size) ? size : 10;
}

async function getInvoices(status: string, search: string, customer: string, delivery: DeliveryFilter, page: number, pageSize: number) {
  const columns = await invoiceOptionalColumns();
  const sortInvoiceNumber = invoiceNumberSortExpression();
  const noEmail = noEmailExpression(columns);
  const overdue = overdueExpression(columns);
  const where: string[] = [];
  const params: unknown[] = [];

  if (status === 'overdue') {
    where.push(overdue);
  } else if (status !== 'all') {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    where.push(`(invoice_number ILIKE $${params.length} OR customer_name ILIKE $${params.length} OR customer_code ILIKE $${params.length} OR customer_email ILIKE $${params.length})`);
  }

  if (customer) {
    params.push(customer);
    where.push(`customer_code = $${params.length}`);
  }

  if (delivery === 'no_email') where.push(noEmail);
  if (delivery === 'emailed') where.push(`NOT ${noEmail}`);

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const countRows = await query<CountRow>(`SELECT COUNT(*) AS count FROM invoices ${whereSql}`, params);
  const total = Number(countRows[0]?.count || 0);

  params.push(pageSize);
  const limitParam = params.length;
  params.push((page - 1) * pageSize);
  const offsetParam = params.length;

  const rows = await query<Invoice>(
    `
    SELECT invoice_number, customer_name, customer_code, customer_email,
      ${optionalColumn(columns.customerPhone, 'customer_phone', 'NULL::text')},
      total, currency, status,
      ${columns.invoiceDate ? `to_char(invoice_date::date, 'YYYY-MM-DD')` : 'NULL::text'} AS invoice_date,
      ${columns.dueDate ? `to_char(due_date::date, 'YYYY-MM-DD')` : 'NULL::text'} AS due_date,
      to_char(${effectiveDueDateExpression(columns)}, 'YYYY-MM-DD') AS effective_due_date,
      ${overdue} AS is_overdue,
      ${daysOverdueExpression(columns)} AS days_overdue,
      mollie_checkout,
      ${optionalColumn(columns.driveFileUrl, 'drive_file_url', 'NULL::text')},
      ${optionalColumn(columns.driveFileId, 'drive_file_id', 'NULL::text')},
      ${optionalColumn(columns.customerFolderId, 'customer_folder_id', 'NULL::text')},
      ${optionalColumn(columns.paymentLinkExpiresAt, 'payment_link_expires_at', 'NULL::timestamptz')},
      ${optionalColumn(columns.sentAt, 'sent_at', 'NULL::timestamptz')},
      reminder_count,
      ${optionalColumn(columns.lastCustomerReminderAt, 'last_customer_reminder_at', 'NULL::timestamptz')},
      ${optionalColumn(columns.nextAdminReminderAt, 'next_admin_reminder_at', 'NULL::timestamptz')},
      ${noEmail} AS no_email
    FROM invoices
    ${whereSql}
    ORDER BY ${sortInvoiceNumber} DESC NULLS LAST, invoice_number DESC
    LIMIT $${limitParam}
    OFFSET $${offsetParam}
    `,
    params,
  );

  return { rows, total };
}

async function getStats() {
  const columns = await invoiceOptionalColumns();
  const noEmail = noEmailExpression(columns);
  const overdue = overdueExpression(columns);
  const rows = await query<Stats>(`
    SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE status = 'pending' AND ${noEmail}) AS pending_no_email,
      COUNT(*) FILTER (WHERE status = 'pending') AS pending,
      COUNT(*) FILTER (WHERE status = 'paid') AS paid,
      COALESCE(SUM(total) FILTER (WHERE status = 'pending'), 0) AS pending_amount,
      COALESCE(SUM(total) FILTER (WHERE status = 'paid'), 0) AS paid_amount,
      COUNT(*) FILTER (WHERE ${overdue}) AS overdue,
      COALESCE(SUM(total) FILTER (WHERE ${overdue}), 0) AS overdue_amount,
      COUNT(*) FILTER (WHERE ${overdue} AND ${noEmail}) AS overdue_no_email
    FROM invoices
  `);
  return rows[0] || EMPTY_STATS;
}

async function getStatusStats() {
  return query<StatusStat>(`
    SELECT COALESCE(status, 'unknown') AS status, COUNT(*) AS count, COALESCE(SUM(total), 0) AS amount
    FROM invoices GROUP BY COALESCE(status, 'unknown') ORDER BY count DESC
  `);
}

async function getMonthlyStats() {
  const columns = await invoiceOptionalColumns();
  const sortDate = invoiceDateExpression(columns);
  if (!columns.sentAt && !columns.invoiceDate && !columns.createdAt) return [];
  // sortDate is timestamptz: convert to Amsterdam wall time before bucketing, so an
  // invoice sent at 00:30 local on the 1st lands in the right month. The window is
  // the current month plus the 5 before it (6 whole calendar months).
  const local = `(${sortDate})::timestamptz AT TIME ZONE '${CRM_TIME_ZONE}'`;
  const month = `date_trunc('month', ${local})`;
  return query<MonthStat>(`
    SELECT to_char(${month}, 'Mon YYYY') AS month,
      COALESCE(SUM(total), 0) AS total_amount, COUNT(*) AS invoice_count
    FROM invoices
    WHERE ${local} >= date_trunc('month', now() AT TIME ZONE '${CRM_TIME_ZONE}') - interval '5 months'
    GROUP BY ${month} ORDER BY ${month} ASC
  `);
}

async function getCustomerOptions() {
  return query<CustomerOption>(`
    SELECT
      customer_code,
      MAX(customer_name) AS customer_name
    FROM invoices
    WHERE customer_code IS NOT NULL
      AND customer_code <> ''
    GROUP BY customer_code
    ORDER BY MAX(customer_name) ASC NULLS LAST, customer_code ASC
  `);
}

function statusClass(status: string | null) {
  return `badge ${status || 'other'}`;
}

export default async function Home({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const status = params.status || 'all';
  const search = params.search?.trim() || '';
  const customer = params.customer?.trim() || '';
  const delivery = deliveryValue(params.delivery);
  const pageSize = pageSizeValue(params.pageSize);
  const requestedPage = Math.max(1, Number(params.page || 1) || 1);

  let invoices: Invoice[] = [];
  let totalInvoices = 0;
  let stats: Stats = EMPTY_STATS;
  let statusStats: StatusStat[] = [];
  let monthlyStats: MonthStat[] = [];
  let customers: CustomerOption[] = [];
  let loadError: string | null = null;

  try {
    const [invoiceResult, statsResult, statusStatsResult, monthlyStatsResult, customerResult] = await Promise.all([
      getInvoices(status, search, customer, delivery, requestedPage, pageSize),
      getStats(),
      getStatusStats(),
      getMonthlyStats(),
      getCustomerOptions(),
    ]);
    invoices = invoiceResult.rows;
    totalInvoices = invoiceResult.total;
    stats = statsResult;
    statusStats = statusStatsResult;
    monthlyStats = monthlyStatsResult;
    customers = customerResult;
  } catch (error) {
    loadError = publicErrorMessage(error, 'Could not load data from the database', 'page /');
  }

  const pageCount = Math.max(1, Math.ceil(totalInvoices / pageSize));
  const page = Math.min(requestedPage, pageCount);
  const pageHref = (targetPage: number) => {
    const next = new URLSearchParams();
    if (status !== 'all') next.set('status', status);
    if (search) next.set('search', search);
    if (customer) next.set('customer', customer);
    if (delivery !== 'all') next.set('delivery', delivery);
    next.set('pageSize', String(pageSize));
    next.set('page', String(targetPage));
    return `/?${next.toString()}`;
  };

  const maxReminders = maxCustomerReminders();
  const maxStatus = Math.max(...statusStats.map((r) => Number(r.count)), 1);
  const maxMonth = Math.max(...monthlyStats.map((r) => Number(r.total_amount)), 1);
  const collection = Number(stats.total) ? Math.round((Number(stats.paid) / Number(stats.total)) * 100) : 0;

  return (
    <Shell
      title="Customer invoices"
      subtitle="Track billing status, Mollie links and reminder actions."
      crumb="Invoices"
      actions={<Link className="btn ghost" href="/customers">Customers</Link>}
    >
      {loadError ? (
        <div className="panel error-panel">
          <div className="panel-head"><h2>Invoices could not be loaded</h2><span className="pill">Database</span></div>
          <div className="msg">{loadError}</div>
        </div>
      ) : null}

      <section className="kpis">
        <div className="kpi is-primary"><div className="kpi-label">Total invoices</div><div className="kpi-value">{stats.total}</div><div className="kpi-hint">All records</div></div>
        <div className="kpi is-warn"><div className="kpi-label">Pending</div><div className="kpi-value">{stats.pending}</div><div className="kpi-hint">{money(stats.pending_amount)} outstanding{Number(stats.pending_no_email) ? ` · ${stats.pending_no_email} without email` : ''}
          {Number(stats.overdue) ? <Link className="sub" href="/?status=overdue">{stats.overdue} overdue · {money(stats.overdue_amount)}{Number(stats.overdue_no_email) ? ` · ${stats.overdue_no_email} without email` : ''}</Link> : null}</div></div>
        <div className="kpi is-success"><div className="kpi-label">Paid</div><div className="kpi-value">{stats.paid}</div><div className="kpi-hint">{money(stats.paid_amount)} received</div></div>
        <div className="kpi"><div className="kpi-label">Collection rate</div><div className="kpi-value">{collection}%</div><div className="kpi-hint">Paid / total</div></div>
      </section>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-head"><h2>Status overview</h2><span className="pill">By state</span></div>
          {statusStats.length ? (
            <div className="table-wrap"><table>
              <thead><tr><th>Status</th><th className="num">Count</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {statusStats.map((row) => (
                  <tr key={row.status}>
                    <td><span className={statusClass(row.status)}>{row.status}</span>
                      <div className="bar-track"><div className="bar-fill" style={{ width: `${(Number(row.count) / maxStatus) * 100}%` }} /></div>
                    </td>
                    <td className="num strong">{row.count}</td>
                    <td className="money muted">{money(row.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          ) : <div className="empty"><strong>No status data</strong>Records appear once invoices exist.</div>}
        </div>

        <div className="panel">
          <div className="panel-head"><h2>Monthly volume</h2><span className="pill">Last 6 months</span></div>
          {monthlyStats.length ? (
            <div className="table-wrap"><table>
              <thead><tr><th>Month</th><th className="num">Total</th><th className="num">Invoices</th></tr></thead>
              <tbody>
                {monthlyStats.map((row) => (
                  <tr key={row.month}>
                    <td><span className="strong mono">{row.month}</span>
                      <div className="bar-track"><div className="bar-fill" style={{ width: `${(Number(row.total_amount) / maxMonth) * 100}%` }} /></div>
                    </td>
                    <td className="money">{money(row.total_amount)}</td>
                    <td className="num muted">{row.invoice_count}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          ) : <div className="empty"><strong>No dated invoices</strong>Monthly volume needs invoice dates.</div>}
        </div>
      </div>

      <section className="panel">
        <form className="filters" method="get">
          <div className="grow"><input name="search" placeholder="Search invoice, customer, email…" defaultValue={search} /></div>
          <select name="status" defaultValue={status}>
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="overdue">Overdue (pending, past due)</option>
            <option value="paid">Paid</option>
            <option value="failed">Failed</option>
            <option value="manual_review">Manual review</option>
          </select>
          <select name="customer" defaultValue={customer}>
            <option value="">All customers</option>
            {customers.map((item) => (
              <option key={item.customer_code} value={item.customer_code}>
                {item.customer_name || 'Unknown'} ({item.customer_code})
              </option>
            ))}
          </select>
          <select name="delivery" defaultValue={delivery} aria-label="Email delivery">
            <option value="all">Emailed + no email</option>
            <option value="emailed">Emailed</option>
            <option value="no_email">No email (saved only)</option>
          </select>
          <select name="pageSize" defaultValue={String(pageSize)}>
            <option value="10">10 / page</option>
            <option value="20">20 / page</option>
            <option value="50">50 / page</option>
          </select>
          <input type="hidden" name="page" value="1" />
          <button className="btn" type="submit">Filter</button>
          <Link className="btn ghost" href="/">Reset</Link>
        </form>
        <div className="result-meta">
          Showing {invoices.length} of {totalInvoices} invoices
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Invoice</th><th>Customer</th><th>Contact</th><th className="num">Total</th><th>Status</th><th>Payment</th><th>Reminder</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => (
                <tr key={invoice.invoice_number}>
                  <td><span className="main-cell mono">#{invoice.invoice_number}</span><span className="sub">{dateOnly(invoice.invoice_date)}</span>{invoice.effective_due_date ? <span className="sub">Due {dateOnly(invoice.effective_due_date)}</span> : null}</td>
                  <td><span className="main-cell">{invoice.customer_name || '—'}</span><span className="sub">Code: {invoice.customer_code || '—'}</span></td>
                  <td>{invoice.no_email ? <span className="badge other" title="Saved without a customer email: no email and no payment link were sent">No email</span> : (invoice.customer_email || '—')}<span className="sub">{invoice.customer_phone || 'No phone'}</span></td>
                  <td className="money">{money(invoice.total, invoice.currency || 'EUR')}</td>
                  <td><span className={statusClass(invoice.status)}>{invoice.status || 'unknown'}</span>
                    {invoice.is_overdue ? <span className="sub"><span className="badge failed" title={invoice.no_email ? 'Past due. Saved without email: nothing is sent to the customer; you get a "paid or not?" Telegram check.' : 'Past due date'}>Overdue · {Number(invoice.days_overdue || 0)} d</span></span> : null}</td>
                  <td>{paymentStatus(invoice)}{invoice.mollie_checkout ? <span className="sub">Expires: {dateTime(invoice.payment_link_expires_at)}</span> : null}</td>
                  <td>{invoice.no_email ? <><span className="muted" title="No customer reminders (no email). You get a Telegram &quot;paid or not?&quot; check after the due date.">Telegram check only</span><span className="sub">Next admin: {dateTime(invoice.next_admin_reminder_at)}</span></> : <>Count: {invoice.reminder_count || 0}{String(invoice.status || '').toLowerCase() === 'pending' && Number(invoice.reminder_count || 0) >= maxReminders ? <span className="sub"><Link className="badge failed" href="/accountant" title="All reminders sent: no more automatic prompts. Listed under Accountant follow-up.">Accountant</Link></span> : <span className="sub">Next admin: {dateTime(invoice.next_admin_reminder_at)}</span>}</>}</td>
                  <td><InvoiceActions invoiceNumber={invoice.invoice_number} status={invoice.status} noEmail={Boolean(invoice.no_email)} maxRemindersReached={!invoice.no_email && Number(invoice.reminder_count || 0) >= maxReminders} />
                    <span className="sub">{invoice.drive_file_url ? <a href={invoice.drive_file_url} target="_blank" rel="noopener">PDF</a> : 'No PDF'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!invoices.length && !loadError ? <div className="empty"><strong>No invoices found</strong>Try a different search or status filter.</div> : null}
        </div>
        <div className="pagination">
          <Link className={`page-btn ${page <= 1 ? 'disabled' : ''}`} href={pageHref(Math.max(1, page - 1))}>Previous</Link>
          <span>Page {page} of {pageCount}</span>
          <Link className={`page-btn ${page >= pageCount ? 'disabled' : ''}`} href={pageHref(Math.min(pageCount, page + 1))}>Next</Link>
        </div>
      </section>
    </Shell>
  );
}
