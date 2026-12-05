import Link from 'next/link';
import { redirect } from 'next/navigation';
import { InvoiceActions } from './actions';
import { Shell } from './components/Shell';
import { BulkBar, BulkCheckbox, BulkSelectionProvider } from './components/invoices/BulkSelection';
import {
  AgingPanel,
  InvoiceKpis,
  MonthlyVolume,
  Pagination,
  SortHeader,
  StatusBadge,
  StatusOverview,
  StuckSendingPanel,
} from './components/invoices/ListPanels';
import type { BulkItem } from './components/invoices/action-client';
import { resendBlockedUntil, resendCooldownHours, PAYMENT_METHOD_LABELS, type PaymentMethod } from '@/lib/action-completion';
import { customerHref } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import { dateOnly, dateTime, money } from '@/lib/format';
import {
  AGING_BUCKETS,
  AGING_LABELS,
  EMPTY_STATS,
  SORT_KEYS,
  SORT_LABELS,
  STATUS_OPTIONS,
  PAGE_SIZES,
  dueSourceLabel,
  exportHref,
  getAgingStats,
  getCustomerOptions,
  getInvoicePage,
  getInvoiceStats,
  getMonthlyStats,
  getSendingSummary,
  getStatusStats,
  listHref,
  parseInvoiceListQuery,
  type AgingByCurrency,
  type CustomerOption,
  type InvoiceListRow,
  type InvoiceStats,
  type MonthStat,
  type SendingSummary,
  type StatusStat,
} from '@/lib/invoice-list';
import { can, pagePermission, type Role } from '@/lib/permissions';
import { maxCustomerReminders } from '@/lib/schema';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function paymentStatus(invoice: InvoiceListRow) {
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
  if (isPaid) return <span className="muted">{invoice.payment_method ? 'Paid' : 'Paid upfront'}</span>;
  if (String(invoice.status || '').toLowerCase() === 'sending') return <span className="muted">Being sent</span>;
  return <span className="badge failed">Missing link</span>;
}

function paidLine(invoice: InvoiceListRow) {
  if (String(invoice.status || '').toLowerCase() !== 'paid') return null;
  const method = invoice.payment_method
    ? PAYMENT_METHOD_LABELS[invoice.payment_method as PaymentMethod] || invoice.payment_method
    : null;
  if (!invoice.paid_at && !method) return null;
  return <span className="sub">Paid {invoice.paid_at ? dateTime(invoice.paid_at) : ''}{method ? ` · ${method}` : ''}</span>;
}

/** Pages offered on the landing of a role that cannot see the invoice list. */
const LANDING_PAGES: Array<{ href: string; label: string }> = [
  { href: '/customers', label: 'Customers' },
  { href: '/accountant', label: 'Accountant follow-up' },
  { href: '/tax', label: 'Goods overview' },
  { href: '/tax/invoices', label: 'Goods invoices' },
  { href: '/tax/upload', label: 'Upload invoice' },
  { href: '/bank', label: 'Expenses' },
  { href: '/reports/goods', label: 'Goods report' },
  { href: '/reports/expenses', label: 'Expenses report' },
  { href: '/reports/pnl', label: 'P&L' },
  { href: '/periods', label: 'Periods' },
  { href: '/users', label: 'Users' },
];

/** The answer to ?denied=1 (set by the middleware and requirePagePermission). */
function DeniedNotice() {
  return <p className="msg" role="status">Your role cannot open that page.</p>;
}

/**
 * '/' for a role without invoices.view: a plain landing with the pages the role can open. Never a
 * redirect: requirePagePermission sends refused users to '/?denied=1', so redirecting from here loops.
 */
function Landing({ role, denied }: { role: Role; denied: boolean }) {
  const pages = LANDING_PAGES.filter((page) => {
    const permission = pagePermission(page.href);
    return !permission || can(role, permission);
  });
  return (
    <Shell title="CRM" crumb="Home">
      {denied ? <DeniedNotice /> : null}
      <section className="panel" aria-labelledby="landing-title">
        <div className="panel-head"><h2 id="landing-title">Your pages</h2></div>
        {pages.length ? (
          <ul>
            {pages.map((page) => <li key={page.href}><Link href={page.href}>{page.label}</Link></li>)}
          </ul>
        ) : (
          <p className="msg">Your role has no pages in the CRM. Ask an admin for access.</p>
        )}
      </section>
    </Shell>
  );
}

export default async function Home({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const q = parseInvoiceListQuery(params);
  const denied = (Array.isArray(params.denied) ? params.denied[0] : params.denied) === '1';
  const user = await getCurrentUser();
  // Signed out / disabled (the middleware only checks the token): to the login page, never back to '/'.
  if (!user) redirect('/login');
  if (!can(user.role, 'invoices.view')) return <Landing role={user.role} denied={denied} />;
  const role = user.role;
  const canAct = can(role, 'invoices.act');
  const canDelete = can(role, 'invoices.delete');
  const canResolve = can(role, 'invoices.resolve_sending');
  const canExport = can(role, 'invoices.export');

  let invoices: InvoiceListRow[] = [];
  let totalInvoices = 0;
  let page = 1;
  let pageCount = 1;
  let stats: InvoiceStats = EMPTY_STATS;
  let aging: AgingByCurrency[] = [];
  let statusStats: StatusStat[] = [];
  let monthlyStats: MonthStat[] = [];
  let customers: CustomerOption[] = [];
  let sending: SendingSummary = { count: 0, stuckCount: 0, stuck: [] };
  let loadError: string | null = null;

  try {
    const [pageResult, statsResult, agingResult, statusResult, monthlyResult, customerResult, sendingResult] = await Promise.all([
      getInvoicePage(q),
      getInvoiceStats(),
      getAgingStats(),
      getStatusStats(),
      getMonthlyStats(),
      getCustomerOptions(),
      getSendingSummary(),
    ]);
    invoices = pageResult.rows;
    totalInvoices = pageResult.total;
    page = pageResult.page;
    pageCount = pageResult.pageCount;
    stats = statsResult;
    aging = agingResult;
    statusStats = statusResult;
    monthlyStats = monthlyResult;
    customers = customerResult;
    sending = sendingResult;
  } catch (error) {
    loadError = publicErrorMessage(error, 'Could not load data from the database', 'page /');
  }

  const query = { ...q, page };
  const maxReminders = maxCustomerReminders();
  const cooldownHours = resendCooldownHours();
  const now = Date.now();

  const rowInfo = invoices.map((invoice) => {
    const isPending = String(invoice.status || '').toLowerCase() === 'pending';
    const noEmail = Boolean(invoice.no_email);
    const maxReached = !noEmail && Number(invoice.reminder_count || 0) >= maxReminders;
    const blocked = isPending && !noEmail && !maxReached
      ? resendBlockedUntil(invoice.last_customer_reminder_at, cooldownHours, now)
      : null;
    return { invoice, isPending, noEmail, maxReached, blockedUntil: blocked ? blocked.toISOString() : null };
  });

  const bulkItems: BulkItem[] = canAct
    ? rowInfo
        .filter((r) => r.isPending)
        .map((r) => ({
          invoiceNumber: r.invoice.invoice_number,
          resendable: !r.noEmail && !r.maxReached && !r.blockedUntil,
          resendReason: r.noEmail
            ? 'No customer email'
            : r.maxReached
              ? `All ${maxReminders} reminders were sent`
              : r.blockedUntil
                ? `Cooldown until ${dateTime(r.blockedUntil)}`
                : null,
        }))
    : [];

  const hasFilters = Boolean(q.search || q.customer || q.status !== 'all' || q.delivery !== 'all' || q.aging || q.currency);

  return (
    <Shell
      title="Customer invoices"
      subtitle="Track billing status, Mollie links and reminder actions."
      crumb="Invoices"
      actions={<>
        {canExport ? <a className="btn ghost" href={exportHref(query)}>Export CSV</a> : null}
        <Link className="btn ghost" href="/customers">Customers</Link>
      </>}
    >
      {denied ? <DeniedNotice /> : null}
      {loadError ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>Invoices could not be loaded</h2><span className="pill">Database</span></div>
          <div className="msg">{loadError}</div>
        </div>
      ) : null}

      <StuckSendingPanel summary={sending} canResolve={canResolve} canDelete={canDelete} />

      <InvoiceKpis stats={stats} sendingCount={sending.count} />

      <AgingPanel aging={aging} />

      <div className="grid-2">
        <StatusOverview rows={statusStats} />
        <MonthlyVolume rows={monthlyStats} />
      </div>

      <section className="panel" aria-label="Invoice list">
        <form className="filters no-print" method="get" role="search" aria-label="Filter invoices">
          <div className="grow">
            <input name="search" type="search" placeholder="Search invoice, customer, email…" aria-label="Search invoice, customer or email" defaultValue={q.search} />
          </div>
          <select name="status" defaultValue={q.status} aria-label="Status">
            {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            {STATUS_OPTIONS.some((o) => o.value === q.status) ? null : <option value={q.status}>{q.status}</option>}
          </select>
          <select name="customer" defaultValue={q.customer} aria-label="Customer">
            <option value="">All customers</option>
            {customers.map((item) => (
              <option key={item.customer_code} value={item.customer_code}>
                {item.customer_name || 'Unknown'} ({item.customer_code})
              </option>
            ))}
          </select>
          <select name="delivery" defaultValue={q.delivery} aria-label="Email delivery">
            <option value="all">Emailed + no email</option>
            <option value="emailed">Emailed</option>
            <option value="no_email">No email (saved only)</option>
          </select>
          <select name="aging" defaultValue={q.aging} aria-label="Aging">
            <option value="">Any age</option>
            {AGING_BUCKETS.map((bucket) => (
              <option key={bucket} value={bucket}>{bucket === 'not_due' ? 'Not due yet' : `${AGING_LABELS[bucket]} overdue`}</option>
            ))}
          </select>
          <select name="sort" defaultValue={q.sort} aria-label="Sort by">
            {SORT_KEYS.map((key) => <option key={key} value={key}>Sort: {SORT_LABELS[key]}</option>)}
          </select>
          <select name="dir" defaultValue={q.dir} aria-label="Sort direction">
            <option value="desc">Descending</option>
            <option value="asc">Ascending</option>
          </select>
          <select name="pageSize" defaultValue={String(q.pageSize)} aria-label="Invoices per page">
            {PAGE_SIZES.map((size) => <option key={size} value={size}>{size} / page</option>)}
          </select>
          {/* The currency filter comes only from the aging links; keep it when the form is submitted. */}
          {q.currency ? <input type="hidden" name="currency" value={q.currency} /> : null}
          <button className="btn" type="submit">Filter</button>
          <Link className="btn ghost" href="/">Reset</Link>
        </form>
        {q.currency ? (
          <div className="actions no-print" role="group" aria-label="Active filters">
            <span className="pill">Currency: {q.currency}</span>
            <Link className="btn small ghost" href={listHref(query, { currency: '', page: 1 })} aria-label={`Remove the currency filter ${q.currency}`}>
              Clear currency
            </Link>
          </div>
        ) : null}
        <div className="result-meta" role="status" aria-live="polite">
          Showing {invoices.length} of {totalInvoices} invoices{hasFilters ? ' (filtered)' : ''}
        </div>

        <BulkSelectionProvider items={bulkItems}>
          {canAct ? <BulkBar /> : null}
          <div className="table-wrap cards">
            <table>
              <caption className="visually-hidden">Customer invoices</caption>
              <thead>
                <tr>
                  {canAct ? <th scope="col"><span className="visually-hidden">Select</span></th> : null}
                  <SortHeader q={query} sortKey="number" label="Invoice" />
                  <SortHeader q={query} sortKey="date" label="Date" />
                  <SortHeader q={query} sortKey="due" label="Due" />
                  <SortHeader q={query} sortKey="customer" label="Customer" />
                  <th scope="col">Contact</th>
                  <SortHeader q={query} sortKey="total" label="Total" className="num" />
                  <SortHeader q={query} sortKey="status" label="Status" />
                  <th scope="col">Payment</th>
                  <th scope="col">Reminder</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rowInfo.map(({ invoice, isPending, noEmail, maxReached, blockedUntil }) => {
                  const href = customerHref(invoice);
                  const source = dueSourceLabel(invoice);
                  const isSending = String(invoice.status || '').toLowerCase() === 'sending';
                  return (
                    <tr key={invoice.invoice_number}>
                      {canAct ? (
                        <td data-label={isPending ? "Select" : ""}>{isPending ? <BulkCheckbox invoiceNumber={invoice.invoice_number} /> : null}</td>
                      ) : null}
                      <td data-label="Invoice">
                        <Link className="main-cell mono" href={`/invoices/${encodeURIComponent(invoice.invoice_number)}`}>#{invoice.invoice_number}</Link>
                      </td>
                      <td data-label="Date">{dateOnly(invoice.invoice_date)}</td>
                      <td data-label="Due">
                        {invoice.effective_due_date ? dateOnly(invoice.effective_due_date) : '—'}
                        {source ? <span className="sub">{source}</span> : null}
                      </td>
                      <td data-label="Customer">
                        {href ? <Link className="main-cell" href={href}>{invoice.customer_name || 'Unknown'}</Link> : <span className="main-cell">{invoice.customer_name || '—'}</span>}
                        <span className="sub">Code: {invoice.customer_code || '—'}</span>
                      </td>
                      <td data-label="Contact">
                        {noEmail ? <span className="badge other" title="Saved without a customer email: no email and no payment link were sent">No email</span> : (invoice.customer_email || '—')}
                        <span className="sub">{invoice.customer_phone || 'No phone'}</span>
                      </td>
                      <td className="money num" data-label="Total">{money(invoice.total, invoice.currency)}</td>
                      <td data-label="Status">
                        <StatusBadge status={invoice.status} />
                        {isSending && invoice.sending_stuck ? <span className="sub"><span className="badge failed" title="The e-mail step did not finish in 15 minutes">Stuck</span></span> : null}
                        {invoice.is_overdue ? <span className="sub"><span className="badge failed" title={noEmail ? 'Past due. Saved without email: nothing is sent to the customer; you get a "paid or not?" Telegram check.' : 'Past due date'}>Overdue · {Number(invoice.days_overdue || 0)} d</span></span> : null}
                        {paidLine(invoice)}
                      </td>
                      <td data-label="Payment">
                        {paymentStatus(invoice)}
                        {invoice.mollie_checkout ? <span className="sub">Expires: {dateTime(invoice.payment_link_expires_at)}</span> : null}
                      </td>
                      <td data-label="Reminder">
                        {noEmail ? (
                          <><span className="muted" title="No customer reminders (no email). You get a Telegram &quot;paid or not?&quot; check after the due date.">Telegram check only</span><span className="sub">Next admin: {dateTime(invoice.next_admin_reminder_at)}</span></>
                        ) : (
                          <>Count: {invoice.reminder_count || 0}
                            {isPending && maxReached
                              ? <span className="sub"><Link className="badge failed" href="/accountant" title="All reminders sent: no more automatic prompts. Listed under Accountant follow-up.">Accountant</Link></span>
                              : <span className="sub">Next admin: {dateTime(invoice.next_admin_reminder_at)}</span>}
                          </>
                        )}
                      </td>
                      <td data-label="Actions">
                        <InvoiceActions
                          invoiceNumber={invoice.invoice_number}
                          status={invoice.status}
                          noEmail={noEmail}
                          maxRemindersReached={maxReached}
                          resendBlockedUntil={blockedUntil}
                          canAct={canAct}
                          canDelete={canDelete}
                          canResolveSending={canResolve && Boolean(invoice.sending_stuck)}
                        />
                        <span className="sub">{invoice.drive_file_url ? <a href={invoice.drive_file_url} target="_blank" rel="noopener" aria-label={`PDF of invoice ${invoice.invoice_number}`}>PDF</a> : 'No PDF'}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!invoices.length && !loadError ? <div className="empty"><strong>No invoices found</strong>Try a different search or status filter.</div> : null}
          </div>
        </BulkSelectionProvider>
        <Pagination q={query} page={page} pageCount={pageCount} />
      </section>
    </Shell>
  );
}
