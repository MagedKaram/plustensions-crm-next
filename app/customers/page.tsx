import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../components/Shell';
import { UI } from '../components/NavIcon';
import { SortLink } from '../components/invoices/SortLink';
import { CountCard, MoneyLines, PhoneLink, driveFolderHref, plural } from '../components/money-in/MoneyIn';
import { getCustomerCounts, getCustomerListExtras, getCustomers, type CustomerCounts, type CustomerListExtra, type CustomerSummary } from '@/lib/customers';
import { publicErrorMessage } from '@/lib/errors';
import { shortDate, sumByCurrency } from '@/lib/format';
import { can } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Customers' };

type SearchParams = Promise<{ q?: string; sort?: string; dir?: string }>;

const LIMIT = 300;

type SortKey = 'name' | 'open' | 'overdue' | 'last';
const SORTS: Record<SortKey, { label: string; firstDir: 'asc' | 'desc' }> = {
  name: { label: 'Customer', firstDir: 'asc' },
  open: { label: 'Open', firstDir: 'desc' },
  overdue: { label: 'Overdue', firstDir: 'desc' },
  last: { label: 'Last invoice', firstDir: 'desc' },
};

function sortKey(value: string | undefined): SortKey {
  return value === 'open' || value === 'overdue' || value === 'last' ? value : 'name';
}

function customerPageHref(customer: CustomerSummary) {
  return `/customers/${encodeURIComponent(customer.customer_key)}`;
}

function listHref(q: string, sort: SortKey, dir: 'asc' | 'desc') {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (sort !== 'name') params.set('sort', sort);
  if (dir !== SORTS[sort].firstDir) params.set('dir', dir);
  const text = params.toString();
  return text ? `/customers?${text}` : '/customers';
}

/** Largest amount in any one currency: only used to order rows, never shown or added across currencies. */
const biggest = (amounts: Array<{ amount: number }>) => amounts.reduce((max, a) => Math.max(max, a.amount), 0);

function timeOf(value: unknown): number {
  if (!value) return 0;
  const t = new Date(value as string).getTime();
  return Number.isFinite(t) ? t : 0;
}

type Row = {
  customer: CustomerSummary;
  open: Array<{ currency: string; amount: number }>;
  overdue: Array<{ currency: string; amount: number }>;
  lastAt: CustomerListExtra['last_invoice_at'];
};

function SortHeader({ q, sort, dir, column, className }: { q: string; sort: SortKey; dir: 'asc' | 'desc'; column: SortKey; className?: string }) {
  const active = sort === column;
  const nextDir = active ? (dir === 'asc' ? 'desc' : 'asc') : SORTS[column].firstDir;
  return (
    <th scope="col" className={className} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <SortLink href={listHref(q, column, nextDir)} label={`Sort by ${SORTS[column].label.toLowerCase()}, ${nextDir === 'asc' ? 'ascending' : 'descending'}`}>
        {SORTS[column].label}{active ? (dir === 'asc' ? ' ▲' : ' ▼') : ''}
      </SortLink>
    </th>
  );
}

export default async function CustomersPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const q = String(params.q ?? '').trim().slice(0, 200);
  const sort = sortKey(params.sort);
  const dir: 'asc' | 'desc' = params.dir === 'asc' || params.dir === 'desc' ? params.dir : SORTS[sort].firstDir;
  const user = await getCurrentUser();

  if (!user || !can(user.role, 'customers.view')) {
    return (
      <Shell title="Customers">
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>No access</h2></div>
          <div className="msg">Your role cannot view customers.</div>
        </div>
      </Shell>
    );
  }

  let customers: CustomerSummary[] = [];
  let extras = new Map<string, CustomerListExtra>();
  let counts: CustomerCounts | null = null;
  let error: string | null = null;

  try {
    customers = await getCustomers(LIMIT, q);
    extras = await getCustomerListExtras(customers.map((c) => c.customer_key));
    // The list stops at LIMIT customers: count every customer for the cards in that case.
    if (!q && customers.length >= LIMIT) counts = await getCustomerCounts();
  } catch (caught) {
    error = publicErrorMessage(caught, 'Could not load data from the database', 'page /customers');
  }

  const rows: Row[] = customers.map((customer) => {
    const extra = extras.get(customer.customer_key);
    return {
      customer,
      open: sumByCurrency(customer.pending_totals),
      overdue: sumByCurrency(extra?.overdue_totals ?? []),
      lastAt: extra?.last_invoice_at ?? null,
    };
  });

  const name = (r: Row) => (r.customer.customer_name || r.customer.customer_key).toLowerCase();
  const sign = dir === 'asc' ? 1 : -1;
  const sorted = [...rows].sort((a, b) => {
    let diff = 0;
    if (sort === 'open') diff = biggest(a.open) - biggest(b.open);
    else if (sort === 'overdue') diff = biggest(a.overdue) - biggest(b.overdue) || a.customer.overdue_count - b.customer.overdue_count;
    else if (sort === 'last') diff = timeOf(a.lastAt) - timeOf(b.lastAt);
    else diff = name(a).localeCompare(name(b));
    return diff * sign || name(a).localeCompare(name(b));
  });

  const capped = customers.length >= LIMIT;
  const customerCount = counts?.customers ?? customers.length;
  const withOpen = counts?.withOpen ?? customers.filter((c) => c.pending_count > 0).length;
  const withOverdue = counts?.withOverdue ?? customers.filter((c) => c.overdue_count > 0).length;

  return (
    <Shell title="Customers" subtitle="Everyone you have invoiced, and what each customer still has to pay.">
      {error ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>Customers could not be loaded</h2></div>
          <div className="msg">{error}</div>
        </div>
      ) : null}

      {!q && !error ? (
        <section className="kpis mi-kpis" aria-label="Customer totals">
          <CountCard label="Customers" icon={UI.inbox} tone="primary" value={capped && !counts ? `${LIMIT}+` : customerCount} hint={capped ? `The first ${LIMIT} by name are listed` : 'With at least one invoice'} />
          <CountCard label="With open invoices" icon={UI.coins} value={withOpen} hint={withOpen ? 'Have something left to pay' : 'Everybody has paid'} />
          <CountCard
            label="With overdue invoices"
            icon={UI.alert}
            tone={withOverdue ? 'danger' : undefined}
            value={withOverdue}
            hint={withOverdue ? 'Past the due date' : 'Nobody is late'}
            foot={withOverdue ? <Link href={listHref('', 'overdue', 'desc')}>Show most overdue first</Link> : null}
          />
        </section>
      ) : null}

      <section className="panel flush" aria-labelledby="customers-title">
        <div className="panel-head mi-list-head">
          <h2 id="customers-title" className="visually-hidden">Customer list</h2>
          <form className="btn-row mi-search" method="get" role="search" aria-label="Search customers">
            <div className="search-field">
              {UI.search}
              <input id="customer-search" name="q" type="search" defaultValue={q} placeholder="Search name, code or email" aria-label="Search name, code or email" maxLength={200} />
            </div>
            <div className="mi-phone-only">
              <label htmlFor="customer-sort" className="visually-hidden">Sort by</label>
              <select id="customer-sort" name="sort" defaultValue={sort}>
                <option value="name">Sort by name</option>
                <option value="open">Most open first</option>
                <option value="overdue">Most overdue first</option>
                <option value="last">Latest invoice first</option>
              </select>
            </div>
            {/* Keep a reversed column sort when searching (the select above only carries the sort key). */}
            {dir !== SORTS[sort].firstDir ? <input type="hidden" name="dir" value={dir} /> : null}
            <button className="btn ghost" type="submit">Search</button>
            {q ? <Link className="btn quiet" href={listHref('', sort, dir)}>Clear</Link> : null}
          </form>
        </div>

        <div className="table-wrap cards mi-flush-table">
          <table>
            <caption className="visually-hidden">Customers</caption>
            <thead>
              <tr>
                <SortHeader q={q} sort={sort} dir={dir} column="name" />
                <SortHeader q={q} sort={sort} dir={dir} column="open" className="num" />
                <SortHeader q={q} sort={sort} dir={dir} column="overdue" className="num" />
                <SortHeader q={q} sort={sort} dir={dir} column="last" />
                <th scope="col" className="num"><span className="visually-hidden">Links</span></th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(({ customer, open, overdue, lastAt }) => {
                const href = customerPageHref(customer);
                const folder = driveFolderHref(customer.customer_folder_id);
                const sub = [customer.customer_code, customer.customer_email].filter(Boolean).join(', ');
                return (
                  <tr key={customer.customer_key}>
                    <th scope="row" data-label="Customer" className="cell-clip">
                      <Link className="main-cell" href={href}>{customer.customer_name || customer.customer_key}</Link>
                      <span className="sub" title={sub || undefined}>{sub || 'No code or email'}</span>
                      <span className="sub">{customer.customer_phone ? <PhoneLink className="mi-quiet-link" phone={customer.customer_phone} /> : 'No phone'}</span>
                    </th>
                    <td data-label="Open" className="num">
                      <MoneyLines amounts={open} empty="Nothing open" />
                      {customer.pending_count ? <span className="sub">{plural(customer.pending_count, 'invoice')}</span> : null}
                    </td>
                    <td data-label="Overdue" className={`num${overdue.length ? '' : ' mi-hide-phone'}`}>
                      <MoneyLines amounts={overdue} className="is-late" empty="None" />
                      {customer.overdue_count ? <span className="sub">{plural(customer.overdue_count, 'invoice')}</span> : null}
                    </td>
                    <td data-label="Last invoice" className="nowrap">
                      {lastAt ? shortDate(lastAt, 'time') : <span className="muted">No date</span>}
                      <span className="sub">{plural(customer.invoice_count, 'invoice')}, {customer.paid_count} paid</span>
                    </td>
                    <td data-label="" className="num">
                      <span className="mi-row-links">
                        {folder ? <a className="mi-quiet-link" href={folder} target="_blank" rel="noopener noreferrer" aria-label={`Drive folder of ${customer.customer_name || customer.customer_key}`}>Drive</a> : null}
                        <Link className="btn quiet small" href={`${href}/statement`} aria-label={`Statement for ${customer.customer_name || customer.customer_key}`}>Statement</Link>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!customers.length && !error ? (
            q ? (
              <div className="empty">
                <strong>No customer matches “{q}”</strong>
                Check the spelling, or search for a customer code or email address.
                <div className="btn-row"><Link className="btn ghost small" href="/customers">Show all customers</Link></div>
              </div>
            ) : (
              <div className="empty">
                <strong>No customers yet</strong>
                Customers appear here as soon as their first invoice is sent.
                <div className="btn-row"><Link className="btn ghost small" href="/">Go to invoices</Link></div>
              </div>
            )
          ) : null}
        </div>
        {customers.length ? (
          <p className="result-meta mi-inset" role="status" aria-live="polite">
            {plural(customers.length, 'customer')}{q ? ` matching “${q}”` : ''}{capped ? `, the first ${LIMIT} by name${sort === 'name' ? '' : '. Sorting covers only these'}` : ''}
          </p>
        ) : null}
      </section>
    </Shell>
  );
}
