import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { InvoiceActions } from './actions';
import { Shell } from './components/Shell';
import { UI } from './components/NavIcon';
import { BulkBar, BulkCheckbox, BulkSelectionProvider } from './components/invoices/BulkSelection';
import { InvoiceCards, MonthlyChart, OwingChart, dashboardCurrency } from './components/invoices/Dashboard';
import { AgingPanel, Pagination, SortHeader, StatusBadge, StuckSendingPanel, statusLabel } from './components/invoices/ListPanels';
import { PhoneLink } from './components/money-in/MoneyIn';
import type { BulkItem } from './components/invoices/action-client';
import { resendBlockedUntil, resendCooldownHours, PAYMENT_METHOD_LABELS, type PaymentMethod } from '@/lib/action-completion';
import { customerHref } from '@/lib/customers';
import { getMonthlySplit, getReceivedThisMonth, getTopOwing, type MonthSplit, type OwingCustomer, type ReceivedSummary } from '@/lib/dashboard';
import { publicErrorMessage } from '@/lib/errors';
import { money, shortDate, shortDateTime } from '@/lib/format';
import {
  AGING_BUCKETS,
  AGING_LABELS,
  EMPTY_STATS,
  SORT_KEYS,
  SORT_LABELS,
  PAGE_SIZES,
  dueSourceLabel,
  exportHref,
  getAgingStats,
  getCustomerOptions,
  getInvoicePage,
  getInvoiceStats,
  getInvoiceStatusCounts,
  getSendingSummary,
  getStatusStats,
  listHref,
  parseInvoiceListQuery,
  type AgingByCurrency,
  type CustomerOption,
  type InvoiceListQuery,
  type InvoiceListRow,
  type InvoiceStats,
  type InvoiceStatusCounts,
  type SendingSummary,
  type StatusStat,
} from '@/lib/invoice-list';
import { can, pagePermission, type Role } from '@/lib/permissions';
import { maxCustomerReminders } from '@/lib/schema';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Invoices' };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function paymentStatus(invoice: InvoiceListRow) {
  const isPaid = String(invoice.status || '').toLowerCase() === 'paid';
  if (invoice.mollie_checkout) {
    return <a className="nowrap" href={invoice.mollie_checkout} target="_blank" rel="noopener">Pay link</a>;
  }
  // no_email first: these invoices were saved without a customer e-mail, so no
  // payment link was ever sent by e-mail. "paid" can mean paid upfront (v41 saves
  // paid-upfront invoices without e-mail too) or marked paid later in the CRM.
  if (invoice.no_email) {
    return <span className="muted">{isPaid ? 'Paid, no email' : 'No link (no email)'}</span>;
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
  return <span className="sub">{invoice.paid_at ? shortDateTime(invoice.paid_at) : ''}{invoice.paid_at && method ? ', ' : ''}{method || ''}</span>;
}

/**
 * Expiry date of the Mollie link, always shown. On a pending invoice it is marked when the link
 * has expired or ends within 14 days (on a paid invoice an old link no longer matters).
 */
function LinkExpiry({ invoice }: { invoice: InvoiceListRow }) {
  if (!invoice.mollie_checkout || !invoice.payment_link_expires_at) return null;
  const ends = new Date(invoice.payment_link_expires_at).getTime();
  if (!Number.isFinite(ends)) return null;
  const days = Math.ceil((ends - Date.now()) / 86400000);
  const warn = days <= 14 && String(invoice.status || '').toLowerCase() === 'pending';
  const when = shortDate(invoice.payment_link_expires_at, 'time');
  return <span className={`sub${warn ? ' is-late' : ''}`}>{days < 0 ? `Link expired ${when}` : `Link ends ${when}`}</span>;
}

/** Pages offered on the landing of a role that cannot see the invoice list. */
const LANDING_PAGES: Array<{ href: string; label: string; hint: string }> = [
  { href: '/customers', label: 'Customers', hint: 'Who bought, what is still open' },
  { href: '/accountant', label: 'Needs a call', hint: 'Invoices after the last reminder' },
  { href: '/tax/invoices', label: 'Goods invoices', hint: 'Supplier invoices for stock' },
  { href: '/tax/upload', label: 'Upload an invoice', hint: 'Add a supplier invoice' },
  { href: '/bank', label: 'Expenses', hint: 'Receipts and other costs' },
  { href: '/reports/pnl', label: 'Profit & loss', hint: 'Income against costs' },
  { href: '/periods', label: 'Close a quarter', hint: 'Lock a filed VAT period' },
  { href: '/users', label: 'Manage users', hint: 'Who can sign in' },
];

/** The answer to ?denied=1 (set by the middleware and requirePagePermission). */
function DeniedNotice() {
  return <p className="alert warn" role="status">Your role cannot open that page.</p>;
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
    <Shell title="Welcome" subtitle="Pick where you want to start.">
      {denied ? <DeniedNotice /> : null}
      {pages.length ? (
        <section className="kpis" aria-label="Your pages">
          {pages.map((page) => (
            <Link className="kpi" key={page.href} href={page.href}>
              <span className="kpi-label" style={{ color: 'var(--ink)', fontWeight: 600, fontSize: 15 }}>{page.label}</span>
              <span className="kpi-hint">{page.hint}</span>
            </Link>
          ))}
        </section>
      ) : (
        <div className="empty"><strong>No pages yet</strong>Your role has no pages in the CRM. Ask an admin for access.</div>
      )}
    </Shell>
  );
}

type Tab = { status: string; label: string; alert?: boolean };

const TABS: Tab[] = [
  { status: 'overdue', label: 'Overdue', alert: true },
  { status: 'pending', label: 'Pending' },
  { status: 'paid', label: 'Paid' },
];
const ALL_TAB: Tab = { status: 'all', label: 'All' };
/** Statuses that get a tab only while invoices have them (or the tab is open): sending first, then the rest. */
const EXTRA_ORDER = ['sending', 'failed', 'manual_review'];

/**
 * Status tabs. The counts follow the other filters (search, customer, aging, email, currency), so a
 * tab shows how many rows it would list. Sending, failed, needs review and any other stored status
 * get a tab while any invoice has that status.
 */
function StatusTabs({ q, counts, present }: { q: InvoiceListQuery; counts: InvoiceStatusCounts; present: string[] }) {
  const count = (status: string) => (status === 'all' ? counts.all : status === 'overdue' ? counts.overdue : counts.byStatus[status] ?? 0);
  const base = new Set([...TABS, ALL_TAB].map((t) => t.status));
  const extra = [...new Set([...present, ...Object.keys(counts.byStatus), q.status])]
    .filter((status) => status && status !== 'unknown' && !base.has(status))
    .sort((a, b) => {
      const ia = EXTRA_ORDER.indexOf(a);
      const ib = EXTRA_ORDER.indexOf(b);
      return (ia < 0 ? EXTRA_ORDER.length : ia) - (ib < 0 ? EXTRA_ORDER.length : ib) || a.localeCompare(b);
    })
    .map((status): Tab => ({ status, label: statusLabel(status), alert: status === 'failed' }));
  const tabs = [...TABS, ...extra, ALL_TAB];
  return (
    <nav className="tabs" aria-label="Invoice status">
      {tabs.map((tab) => (
        <Link
          key={tab.status}
          className={`tab${tab.alert && count(tab.status) ? ' is-alert' : ''}`}
          href={listHref(q, { status: tab.status, page: 1 })}
          aria-current={q.status === tab.status ? 'page' : undefined}
        >
          {tab.label} <span className="tab-count">{count(tab.status)}</span>
        </Link>
      ))}
    </nav>
  );
}

/**
 * Invoices in a status other than pending, paid or sending (failed, needs review, ...): they are in
 * none of the card totals, so their count and amount per currency are named here.
 */
function OtherStatusNote({ rows }: { rows: StatusStat[] }) {
  const other = rows.filter((row) => row.count && !['pending', 'paid', 'sending', 'unknown'].includes(row.status));
  if (!other.length) return null;
  return (
    <p className="sub" style={{ margin: '-6px 0 18px' }}>
      Not in these totals:{' '}
      {other.map((row, i) => (
        <span key={row.status}>
          {i > 0 ? ', ' : ''}
          <Link href={`/?status=${encodeURIComponent(row.status)}`}>{row.count} {statusLabel(row.status).toLowerCase()}</Link>
          {row.amounts.length ? ` (${row.amounts.map((a) => money(a.amount, a.currency)).join(', ')})` : ''}
        </span>
      ))}
    </p>
  );
}

/** Removable chips for filters that are set but not visible as a tab or in the search box. */
function ActiveFilters({ q, customers }: { q: InvoiceListQuery; customers: CustomerOption[] }) {
  const chips: Array<{ key: string; label: string; href: string }> = [];
  if (q.customer) {
    const name = customers.find((c) => c.customer_code === q.customer)?.customer_name;
    chips.push({ key: 'customer', label: `Customer: ${name || q.customer}`, href: listHref(q, { customer: '', page: 1 }) });
  }
  if (q.aging) chips.push({ key: 'aging', label: q.aging === 'not_due' ? 'Not due yet' : `${AGING_LABELS[q.aging]} late`, href: listHref(q, { aging: '', page: 1 }) });
  if (q.delivery !== 'all') chips.push({ key: 'delivery', label: q.delivery === 'no_email' ? 'No email' : 'Emailed', href: listHref(q, { delivery: 'all', page: 1 }) });
  if (q.currency) chips.push({ key: 'currency', label: `Currency: ${q.currency}`, href: listHref(q, { currency: '', page: 1 }) });
  if (q.search) chips.push({ key: 'search', label: `Search: ${q.search}`, href: listHref(q, { search: '', page: 1 }) });
  if (!chips.length) return null;
  return (
    <div className="btn-row no-print" role="group" aria-label="Active filters" style={{ padding: '0 14px 12px' }}>
      {chips.map((chip) => (
        <span className="chip" key={chip.key}>
          {chip.label}
          <Link href={chip.href} aria-label={`Remove filter ${chip.label}`}>×</Link>
        </span>
      ))}
      <Link className="btn quiet small" href="/">Clear all</Link>
    </div>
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
  let split: MonthSplit[] = [];
  let owing: OwingCustomer[] = [];
  let received: ReceivedSummary = { available: false, thisMonth: [] };
  let customers: CustomerOption[] = [];
  let sending: SendingSummary = { count: 0, stuckCount: 0, stuck: [] };
  let statusStats: StatusStat[] = [];
  let tabCounts: InvoiceStatusCounts = { all: 0, overdue: 0, byStatus: {} };
  let loadError: string | null = null;

  try {
    const [pageResult, statsResult, agingResult, splitResult, owingResult, receivedResult, customerResult, sendingResult, statusResult, tabResult] = await Promise.all([
      getInvoicePage(q),
      getInvoiceStats(),
      getAgingStats(),
      getMonthlySplit(),
      getTopOwing(),
      getReceivedThisMonth(),
      getCustomerOptions(),
      getSendingSummary(),
      getStatusStats(),
      getInvoiceStatusCounts(q),
    ]);
    statusStats = statusResult;
    tabCounts = tabResult;
    invoices = pageResult.rows;
    totalInvoices = pageResult.total;
    page = pageResult.page;
    pageCount = pageResult.pageCount;
    stats = statsResult;
    aging = agingResult;
    split = splitResult;
    owing = owingResult;
    received = receivedResult;
    customers = customerResult;
    sending = sendingResult;
  } catch (error) {
    loadError = publicErrorMessage(error, 'Could not load data from the database', 'page /');
  }

  const query = { ...q, page };
  const maxReminders = maxCustomerReminders();
  const cooldownHours = resendCooldownHours();
  const now = Date.now();
  const currency = dashboardCurrency(stats);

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
                ? `Cooldown until ${shortDateTime(r.blockedUntil)}`
                : null,
        }))
    : [];

  const hasFilters = Boolean(q.search || q.customer || q.status !== 'all' || q.delivery !== 'all' || q.aging || q.currency);

  return (
    <Shell
      title="Invoices"
      subtitle="What customers owe you, and what to do next."
      actions={canExport ? <a className="btn ghost" href={exportHref(query)}>{UI.download}Download CSV</a> : null}
    >
      {denied ? <DeniedNotice /> : null}
      {loadError ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>Invoices could not be loaded</h2><span className="pill">Database</span></div>
          <div className="msg">{loadError}</div>
        </div>
      ) : null}

      <StuckSendingPanel summary={sending} canResolve={canResolve} canDelete={canDelete} />

      <InvoiceCards stats={stats} aging={aging} split={split} received={received} sendingCount={sending.count} currency={currency} />
      <OtherStatusNote rows={statusStats} />

      <div className="grid-3-2">
        <MonthlyChart split={split} currency={currency} />
        <OwingChart owing={owing} currency={currency} />
      </div>

      <section className="panel flush" aria-labelledby="list-title" id="list">
        <div className="panel-head" style={{ padding: '16px 14px 0 16px', marginBottom: 12, alignItems: 'center' }}>
          <h2 id="list-title" className="visually-hidden">Invoice list</h2>
          <StatusTabs q={query} counts={tabCounts} present={[...statusStats.map((s) => s.status), ...(sending.count ? ['sending'] : [])]} />
          <form className="btn-row no-print" method="get" role="search" aria-label="Search invoices" style={{ marginLeft: 'auto', flex: '1 1 320px', justifyContent: 'flex-end' }}>
            <div className="search-field" style={{ flex: '1 1 260px', maxWidth: 360 }}>
              {UI.search}
              <input name="search" type="search" placeholder="Search invoice, customer or email" aria-label="Search invoice, customer or email" defaultValue={q.search} />
            </div>
            <input type="hidden" name="status" value={q.status} />
            {q.currency ? <input type="hidden" name="currency" value={q.currency} /> : null}
            <details className="filter-more">
              <summary className="btn ghost">{UI.filter}More filters</summary>
              <div className="filter-sheet">
                <div>
                  <label htmlFor="f-customer">Customer</label>
                  <select id="f-customer" name="customer" defaultValue={q.customer}>
                    <option value="">All customers</option>
                    {customers.map((item) => (
                      <option key={item.customer_code} value={item.customer_code}>
                        {item.customer_name || 'Unknown'} ({item.customer_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="f-aging">Days late</label>
                  <select id="f-aging" name="aging" defaultValue={q.aging}>
                    <option value="">Any</option>
                    {AGING_BUCKETS.map((bucket) => (
                      <option key={bucket} value={bucket}>{bucket === 'not_due' ? 'Not due yet' : `${AGING_LABELS[bucket]} late`}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="f-delivery">Email</label>
                  <select id="f-delivery" name="delivery" defaultValue={q.delivery}>
                    <option value="all">Emailed and not emailed</option>
                    <option value="emailed">Emailed</option>
                    <option value="no_email">Saved without email</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="f-sort">Sort by</label>
                  <select id="f-sort" name="sort" defaultValue={q.sort}>
                    {SORT_KEYS.map((key) => <option key={key} value={key}>{SORT_LABELS[key]}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="f-dir">Order</label>
                  <select id="f-dir" name="dir" defaultValue={q.dir}>
                    <option value="desc">Newest or highest first</option>
                    <option value="asc">Oldest or lowest first</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="f-size">Per page</label>
                  <select id="f-size" name="pageSize" defaultValue={String(q.pageSize)}>
                    {PAGE_SIZES.map((size) => <option key={size} value={size}>{size} invoices</option>)}
                  </select>
                </div>
                <div className="btn-row" style={{ alignSelf: 'end' }}>
                  <button className="btn" type="submit">Apply</button>
                  <Link className="btn ghost" href="/">Reset</Link>
                </div>
              </div>
            </details>
            <button className="btn visually-hidden" type="submit" tabIndex={-1}>Search</button>
          </form>
        </div>
        <ActiveFilters q={query} customers={customers} />

        <BulkSelectionProvider items={bulkItems}>
          {canAct ? <BulkBar /> : null}
          <div className="table-wrap cards inv-list" style={{ border: 0, borderRadius: 0, borderTop: '1px solid var(--line-2)' }}>
            <table>
              <caption className="visually-hidden">Customer invoices</caption>
              <thead>
                <tr>
                  {canAct ? <th scope="col" style={{ width: 36 }}><span className="visually-hidden">Select</span></th> : null}
                  <SortHeader q={query} sortKey="number" label="Invoice" />
                  <SortHeader q={query} sortKey="customer" label="Customer" />
                  <SortHeader q={query} sortKey="due" label="Due" />
                  <SortHeader q={query} sortKey="total" label="Amount" className="num" />
                  <SortHeader q={query} sortKey="status" label="Status" />
                  <th scope="col">Reminders</th>
                  <th scope="col">Payment link</th>
                  <th scope="col" className="num"><span className="visually-hidden">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rowInfo.map(({ invoice, isPending, noEmail, maxReached, blockedUntil }) => {
                  const href = customerHref(invoice);
                  const source = dueSourceLabel(invoice);
                  const isSending = String(invoice.status || '').toLowerCase() === 'sending';
                  const late = Number(invoice.days_overdue || 0);
                  return (
                    <tr key={invoice.invoice_number}>
                      {canAct ? (
                        <td className="c-sel" data-label={isPending ? 'Select' : ''}>{isPending ? <BulkCheckbox invoiceNumber={invoice.invoice_number} /> : null}</td>
                      ) : null}
                      <td className="c-num" data-label="Invoice">
                        <Link className="main-cell mono" href={`/invoices/${encodeURIComponent(invoice.invoice_number)}`}>#{invoice.invoice_number}</Link>
                        <span className="sub nowrap">{shortDate(invoice.invoice_date)}</span>
                      </td>
                      <td data-label="Customer" className="c-cust cell-clip">
                        {href ? <Link className="main-cell" href={href}>{invoice.customer_name || 'Unknown'}</Link> : <span className="main-cell">{invoice.customer_name || '—'}</span>}
                        <span className="sub">
                          {noEmail ? <span title="Saved without a customer email: no email and no payment link were sent">No email</span> : (invoice.customer_email || 'No email')}
                        </span>
                        <span className="sub">
                          {invoice.customer_phone ? <PhoneLink className="mi-quiet-link" phone={invoice.customer_phone} /> : 'No phone'}
                          {`, code ${invoice.customer_code || '—'}`}
                        </span>
                      </td>
                      <td data-label="Due" className="c-due nowrap">
                        <span className={invoice.is_overdue ? 'is-late' : undefined}>{invoice.effective_due_date ? shortDate(invoice.effective_due_date) : '—'}</span>
                        {invoice.is_overdue ? <span className="sub is-late">{late} {late === 1 ? 'day' : 'days'} late</span> : source ? <span className="sub">{source}</span> : null}
                      </td>
                      <td className="c-amt money num" data-label="Amount">{money(invoice.total, invoice.currency)}</td>
                      <td className="c-status" data-label="Status">
                        <StatusBadge status={invoice.status} overdue={Boolean(invoice.is_overdue)} />
                        {isSending && invoice.sending_stuck ? <span className="sub"><span className="badge failed" title="The e-mail step did not finish in 15 minutes">Stuck</span></span> : null}
                        {paidLine(invoice)}
                      </td>
                      <td className="c-rem" data-label="Reminders">
                        {noEmail ? (
                          <><span className="muted" title="No customer reminders (no email). You get a Telegram &quot;paid or not?&quot; check after the due date.">Telegram check</span><span className="sub nowrap">Next check {shortDateTime(invoice.next_admin_reminder_at)}</span></>
                        ) : (
                          <>
                            <span className="nowrap">{invoice.reminder_count || 0} of {maxReminders} sent</span>
                            {isPending && maxReached
                              ? <span className="sub"><Link className="badge failed" href="/accountant" title="All reminders sent: no more automatic prompts. Listed under Needs a call.">Needs a call</Link></span>
                              : isPending || invoice.next_admin_reminder_at ? <span className="sub nowrap">Next check {shortDateTime(invoice.next_admin_reminder_at)}</span> : null}
                          </>
                        )}
                      </td>
                      <td className="c-pay" data-label="Payment link">
                        <span className="btn-row" style={{ gap: 10, flexWrap: 'nowrap' }}>
                          {paymentStatus(invoice)}
                          {invoice.drive_file_url ? <a href={invoice.drive_file_url} target="_blank" rel="noopener" aria-label={`PDF of invoice ${invoice.invoice_number}`}>PDF</a> : <span className="muted nowrap">No PDF</span>}
                        </span>
                        <LinkExpiry invoice={invoice} />
                      </td>
                      <td className="c-acts" data-label="">
                        <InvoiceActions
                          invoiceNumber={invoice.invoice_number}
                          status={invoice.status}
                          noEmail={noEmail}
                          maxRemindersReached={maxReached}
                          resendBlockedUntil={blockedUntil}
                          canAct={canAct}
                          canDelete={canDelete}
                          canResolveSending={canResolve && Boolean(invoice.sending_stuck)}
                          layout="row"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!invoices.length && !loadError ? (
              <div className="empty">
                <strong>{hasFilters ? 'No invoices match' : 'No invoices yet'}</strong>
                {hasFilters ? 'Try another tab or clear the filters.' : 'New invoices show up here as soon as they are sent.'}
                {hasFilters ? <div className="btn-row"><Link className="btn ghost small" href="/">Clear filters</Link></div> : null}
              </div>
            ) : null}
          </div>
        </BulkSelectionProvider>
        <div style={{ padding: '0 14px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <span className="result-meta" role="status" aria-live="polite" style={{ margin: '14px 0 0' }}>
            {invoices.length} of {totalInvoices} invoices{hasFilters ? ' match' : ''}
          </span>
          <Pagination q={query} page={page} pageCount={pageCount} />
        </div>
      </section>

      <AgingPanel aging={aging} />
    </Shell>
  );
}
