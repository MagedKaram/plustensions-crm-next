import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../../components/Shell';
import { UI } from '../../components/NavIcon';
import { SortLink } from '../../components/invoices/SortLink';
import { plural } from '../../components/money-in/MoneyIn';
import { NoSalesData, PeriodTabs, ReorderBadge, TrendChip, daysAgo, familyHref, gapText, salesMoney, salesQuery } from '../../components/sales/SalesParts';
import { publicErrorMessage } from '@/lib/errors';
import { shortDate, todayIso } from '@/lib/format';
import { can } from '@/lib/permissions';
import { getSalesCustomers, isSalesSchemaMissing, type SalesCustomer } from '@/lib/sales';
import {
  CUSTOMER_SORTS,
  DEFAULT_SALES_PERIOD,
  REORDER_STATUS_LABELS,
  SALES_PERIOD_LABELS,
  countByStatus,
  filterByStatus,
  normalizeCustomerName,
  parseCustomerSort,
  parseSalesPeriod,
  parseSortDir,
  parseStatusFilter,
  sortCustomers,
  type CustomerSortKey,
  type SalesPeriod,
  type SortDir,
  type StatusFilter,
} from '@/lib/sales-logic';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sales customers' };

type SearchParams = Promise<{ period?: string; status?: string; q?: string; sort?: string; dir?: string }>;

const TITLE = 'Sales customers';
const SUBTITLE = 'Every customer who bought something, when they last ordered and how often they usually do.';

type View = { period: SalesPeriod; status: StatusFilter; q: string; sort: CustomerSortKey; dir: SortDir };

/** Status tabs in the order of the work: who to call first. */
const STATUS_TABS: StatusFilter[] = ['all', 'due', 'lapsed', 'active', 'lost'];

function listHref(view: View, change: Partial<View> = {}) {
  const next = { ...view, ...change };
  return `/sales/customers${salesQuery(
    { status: next.status, q: next.q, sort: next.sort, dir: next.dir === CUSTOMER_SORTS[next.sort].firstDir ? null : next.dir, period: next.period },
    { status: 'all', sort: 'status', period: DEFAULT_SALES_PERIOD },
  )}`;
}

function matches(row: SalesCustomer, q: string) {
  if (!q) return true;
  const wanted = normalizeCustomerName(q);
  return normalizeCustomerName(row.name).includes(wanted) || normalizeCustomerName(row.code).includes(wanted) || row.key.includes(wanted);
}

function SortHeader({ view, column, className, label }: { view: View; column: CustomerSortKey; className?: string; label?: string }) {
  const active = view.sort === column;
  const nextDir: SortDir = active ? (view.dir === 'asc' ? 'desc' : 'asc') : CUSTOMER_SORTS[column].firstDir;
  const text = label ?? CUSTOMER_SORTS[column].label;
  return (
    <th scope="col" className={className} aria-sort={active ? (view.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <SortLink href={listHref(view, { sort: column, dir: nextDir })} label={`Sort by ${text.toLowerCase()}, ${nextDir === 'asc' ? 'ascending' : 'descending'}`}>
        {text}{active ? (view.dir === 'asc' ? ' ▲' : ' ▼') : ''}
      </SortLink>
    </th>
  );
}

const PHONE_SORTS: Array<[CustomerSortKey, string]> = [
  ['status', 'Who to call first'],
  ['revenue', 'Most revenue first'],
  ['last', 'Latest order first'],
  ['name', 'Sort by name'],
  ['orders', 'Most orders first'],
  ['gap', 'Shortest gap first'],
  ['change', 'Biggest drop first'],
];

export default async function SalesCustomersPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const sort = parseCustomerSort(params.sort);
  const view: View = {
    period: parseSalesPeriod(params.period),
    status: parseStatusFilter(params.status),
    q: String(params.q ?? '').trim().slice(0, 200),
    sort,
    dir: parseSortDir(params.dir, CUSTOMER_SORTS[sort].firstDir),
  };
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'sales.view')) {
    return (
      <Shell title={TITLE}>
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>No access</h2></div>
          <div className="msg">Your role cannot view sales.</div>
        </div>
      </Shell>
    );
  }

  const today = todayIso();
  let customers: SalesCustomer[] = [];
  let missing = false;
  let error: string | null = null;
  try {
    customers = await getSalesCustomers(view.period, today);
  } catch (caught) {
    if (isSalesSchemaMissing(caught)) missing = true;
    else error = publicErrorMessage(caught, 'Could not load data from the database', 'page /sales/customers');
  }

  const searched = customers.filter((c) => matches(c, view.q));
  const counts = countByStatus(searched);
  const rows = sortCustomers(filterByStatus(searched, view.status), view.sort, view.dir);
  const all = view.period === 'all';
  const filtered = Boolean(view.q) || view.status !== 'all';

  return (
    <Shell title={TITLE} subtitle={SUBTITLE}>
      {error ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>Customers could not be loaded</h2></div>
          <div className="msg">{error}</div>
        </div>
      ) : null}

      {!error && (missing || !customers.length) ? <NoSalesData /> : null}

      {customers.length ? (
        <>
          <div className="sl-toolbar">
            <PeriodTabs period={view.period} hrefFor={(period) => listHref(view, { period })} label="Revenue period" />
            <span className="sl-toolbar-note">Revenue: {SALES_PERIOD_LABELS[view.period].toLowerCase()}{all ? '' : ', against the period before'}</span>
          </div>

          <section className="panel flush" aria-labelledby="sales-customers-title">
            <h2 id="sales-customers-title" className="visually-hidden">Customer list</h2>
            <div className="panel-head mi-list-head">
              <nav className="tabs sl-status-tabs" aria-label="Status">
                {STATUS_TABS.map((status) => (
                  <Link
                    key={status}
                    className="tab"
                    href={listHref(view, { status })}
                    aria-current={view.status === status ? 'page' : undefined}
                  >
                    {status === 'all' ? 'All' : REORDER_STATUS_LABELS[status]}{' '}
                    <span className="tab-count">{status === 'all' ? searched.length : counts[status]}</span>
                  </Link>
                ))}
              </nav>
              <form className="btn-row mi-search" method="get" role="search" aria-label="Search sales customers">
                <div className="search-field">
                  {UI.search}
                  <input name="q" type="search" defaultValue={view.q} placeholder="Search name or code" aria-label="Search name or code" maxLength={200} />
                </div>
                <div className="mi-phone-only">
                  <label htmlFor="sales-sort" className="visually-hidden">Sort by</label>
                  <select id="sales-sort" name="sort" defaultValue={view.sort}>
                    {PHONE_SORTS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </div>
                {view.status !== 'all' ? <input type="hidden" name="status" value={view.status} /> : null}
                {view.period !== DEFAULT_SALES_PERIOD ? <input type="hidden" name="period" value={view.period} /> : null}
                <button className="btn ghost" type="submit">Search</button>
                {view.q ? <Link className="btn quiet" href={listHref(view, { q: '' })}>Clear</Link> : null}
              </form>
            </div>

            <div className="table-wrap cards mi-flush-table sl-cust-list">
              <table>
                <caption className="visually-hidden">Sales customers</caption>
                <thead>
                  <tr>
                    <SortHeader view={view} column="name" />
                    <SortHeader view={view} column="status" />
                    <SortHeader view={view} column="last" />
                    <SortHeader view={view} column="gap" />
                    <SortHeader view={view} column="orders" className="num" />
                    <SortHeader view={view} column="revenue" className="num" />
                    {all ? null : <SortHeader view={view} column="change" className="num" label="Change" />}
                    <th scope="col">Top family</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={c.key}>
                      <th scope="row" data-label="Customer" className="cell-clip c-cust">
                        {c.href ? <Link className="main-cell" href={c.href}>{c.name}</Link> : <span className="main-cell">{c.name}</span>}
                        <span className="sub mono">{c.code || 'No code'}</span>
                      </th>
                      <td data-label="Status" className="c-status"><ReorderBadge status={c.status} /></td>
                      <td data-label="Last order" className="nowrap c-last">
                        {shortDate(c.lastOrder)}
                        <span className="sub">{daysAgo(c.daysSinceLast)}</span>
                      </td>
                      <td data-label="Usually orders" className="c-gap">
                        {gapText(c.usualGapDays)}
                        <span className="sub">{c.expectedNext < today ? 'Was due' : 'Next about'} {shortDate(c.expectedNext)}</span>
                      </td>
                      <td data-label="Orders" className="num c-orders">
                        <span title={plural(c.invoices, 'invoice')}>{c.orders}</span>
                      </td>
                      <td data-label="Revenue" className="num c-rev">
                        <span className="money">{salesMoney(c.revenue)}</span>
                        {all ? null : <span className="sub nowrap">{salesMoney(c.previousRevenue)} before</span>}
                      </td>
                      {all ? null : (
                        <td data-label="Change" className="num c-change">
                          {c.trend === null ? <span className="muted">{c.revenue ? 'New' : '—'}</span> : <TrendChip trend={c.trend} />}
                        </td>
                      )}
                      <td data-label="Top family" className="cell-clip c-family">
                        {c.topFamily ? <Link className="sl-family" href={familyHref(c.topFamily, view.period)} title={c.topFamily}>{c.topFamily}</Link> : <span className="muted">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!rows.length ? (
                <div className="empty">
                  <strong>{view.q ? `No customer matches “${view.q}”` : 'No customers with this status'}</strong>
                  {view.q ? 'Check the spelling, or search for a customer code.' : 'Try another status.'}
                  <div className="btn-row"><Link className="btn ghost small" href={listHref(view, { q: '', status: 'all' })}>Show all customers</Link></div>
                </div>
              ) : null}
            </div>
            {rows.length ? (
              <p className="result-meta mi-inset" role="status" aria-live="polite">
                {plural(rows.length, 'customer')}
                {filtered ? ` of ${customers.length}` : ''}
                {view.q ? ` matching “${view.q}”` : ''}
              </p>
            ) : null}
          </section>
        </>
      ) : null}
    </Shell>
  );
}
