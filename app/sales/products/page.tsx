// Products tab: every product family with its numbers for the period, searchable (family, product or
// shade) and sortable. Each family links to its own page (/sales/products/family?name=...).

import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../../components/Shell';
import { UI } from '../../components/NavIcon';
import { SortLink } from '../../components/invoices/SortLink';
import { plural } from '../../components/money-in/MoneyIn';
import { NoSalesData, PeriodTabs, TrendChip, familyHref, salesMoney, salesQuery } from '../../components/sales/SalesParts';
import { searchText } from '../../components/sales/format';
import { publicErrorMessage } from '@/lib/errors';
import { shortDate, todayIso } from '@/lib/format';
import { can } from '@/lib/permissions';
import { getSalesFamilies, getSalesProducts, isSalesSchemaMissing, type FamilyListItem, type ProductListItem } from '@/lib/sales';
import {
  DEFAULT_SALES_PERIOD,
  PRODUCT_SORTS,
  SALES_PERIOD_LABELS,
  parseProductSort,
  parseSalesPeriod,
  parseSortDir,
  sortProducts,
  type ProductSortKey,
  type SalesPeriod,
  type SortDir,
} from '@/lib/sales-logic';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sales products' };

type SearchParams = Promise<{ period?: string; q?: string; sort?: string; dir?: string }>;

const TITLE = 'Sales products';
const SUBTITLE = 'Product families and what they brought in. Product lines only, EUR excl. VAT.';

const units = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 1 });

/** Product names shown under a family (shade or size first), the rest as "+N more". */
const MAX_NAMES = 5;

type View = { period: SalesPeriod; q: string; sort: ProductSortKey; dir: SortDir };

function listHref(view: View, change: Partial<View> = {}) {
  const next = { ...view, ...change };
  return `/sales/products${salesQuery(
    { q: next.q, sort: next.sort, dir: next.dir === PRODUCT_SORTS[next.sort].firstDir ? null : next.dir, period: next.period },
    { sort: 'revenue', period: DEFAULT_SALES_PERIOD },
  )}`;
}

function SortHeader({ view, column, className, label }: { view: View; column: ProductSortKey; className?: string; label?: string }) {
  const active = view.sort === column;
  const nextDir: SortDir = active ? (view.dir === 'asc' ? 'desc' : 'asc') : PRODUCT_SORTS[column].firstDir;
  const text = label ?? PRODUCT_SORTS[column].label;
  return (
    <th scope="col" className={className} aria-sort={active ? (view.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <SortLink href={listHref(view, { sort: column, dir: nextDir })} label={`Sort by ${text.toLowerCase()}, ${nextDir === 'asc' ? 'ascending' : 'descending'}`}>
        {text}{active ? (view.dir === 'asc' ? ' ▲' : ' ▼') : ''}
      </SortLink>
    </th>
  );
}

const PHONE_SORTS: Array<[ProductSortKey, string]> = [
  ['revenue', 'Most revenue first'],
  ['units', 'Most units first'],
  ['customers', 'Most customers first'],
  ['last', 'Sold most recently'],
  ['trend', 'Biggest growth first'],
  ['name', 'Sort by name'],
];

/** The name of a product inside its family: the shade or size when there is one. */
const shortName = (p: ProductListItem) => p.variant || p.name;

type Row = FamilyListItem & { names: string[]; more: number; hits: string[] };

/** Families with the names of their products; with a search, only families whose name or a product matches. */
function familyRows(families: FamilyListItem[], products: ProductListItem[], q: string): Row[] {
  const byFamily = new Map<string, ProductListItem[]>();
  for (const p of products) {
    const list = byFamily.get(p.family) ?? [];
    list.push(p);
    byFamily.set(p.family, list);
  }
  const wanted = searchText(q);
  const rows: Row[] = [];
  for (const f of families) {
    const own = sortProducts(byFamily.get(f.family) ?? [], 'revenue', 'desc');
    const names = [...new Set(own.map(shortName).filter((name) => name !== f.family))];
    const hits = wanted ? [...new Set(own.filter((p) => searchText(p.name).includes(wanted) || searchText(p.variant).includes(wanted)).map(shortName))] : [];
    if (wanted && !searchText(f.family).includes(wanted) && !hits.length) continue;
    rows.push({ ...f, names: names.slice(0, MAX_NAMES), more: Math.max(0, names.length - MAX_NAMES), hits });
  }
  return rows;
}

export default async function SalesProductsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const sort = parseProductSort(params.sort);
  const view: View = {
    period: parseSalesPeriod(params.period),
    q: String(params.q ?? '').trim().slice(0, 200),
    sort,
    dir: parseSortDir(params.dir, PRODUCT_SORTS[sort].firstDir),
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
  let families: FamilyListItem[] = [];
  let products: ProductListItem[] = [];
  let missing = false;
  let error: string | null = null;
  try {
    [families, products] = await Promise.all([getSalesFamilies(view.period, today), getSalesProducts(view.period, today)]);
  } catch (caught) {
    if (isSalesSchemaMissing(caught)) missing = true;
    else error = publicErrorMessage(caught, 'Could not load data from the database', 'page /sales/products');
  }
  const all = view.period === 'all';
  const rows = sortProducts(familyRows(families, products, view.q), view.sort, view.dir);

  return (
    <Shell title={TITLE} subtitle={SUBTITLE}>
      {error ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>Products could not be loaded</h2></div>
          <div className="msg">{error}</div>
        </div>
      ) : null}
      {!error && (missing || !families.length) ? <NoSalesData /> : null}
      {families.length ? (
        <>
          <div className="sl-toolbar">
            <PeriodTabs period={view.period} hrefFor={(period) => listHref(view, { period })} />
            <span className="sl-toolbar-note">{SALES_PERIOD_LABELS[view.period]}{all ? '' : ', against the period before'}</span>
          </div>
          <section className="panel flush" aria-labelledby="sales-families-title">
            <div className="panel-head mi-list-head">
              <div>
                <h2 id="sales-families-title">Product families</h2>
                <p>Open a family to see its shades, sizes and customers.</p>
              </div>
              <form className="btn-row mi-search" method="get" role="search" aria-label="Search products">
                <div className="search-field">
                  {UI.search}
                  <input name="q" type="search" defaultValue={view.q} placeholder="Search family, product or shade" aria-label="Search family, product or shade" maxLength={200} />
                </div>
                <div className="mi-phone-only">
                  <label htmlFor="products-sort" className="visually-hidden">Sort by</label>
                  <select id="products-sort" name="sort" defaultValue={view.sort}>
                    {PHONE_SORTS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </div>
                {view.period !== DEFAULT_SALES_PERIOD ? <input type="hidden" name="period" value={view.period} /> : null}
                <button className="btn ghost" type="submit">Search</button>
                {view.q ? <Link className="btn quiet" href={listHref(view, { q: '' })}>Clear</Link> : null}
              </form>
            </div>
            <div className="table-wrap cards mi-flush-table sl-fam-list">
              <table>
                <caption className="visually-hidden">Product families</caption>
                <thead>
                  <tr>
                    <SortHeader view={view} column="name" label="Family" />
                    <SortHeader view={view} column="revenue" className="num" />
                    {all ? null : <SortHeader view={view} column="trend" className="num" label="Change" />}
                    <SortHeader view={view} column="units" className="num" />
                    <SortHeader view={view} column="customers" className="num" />
                    <SortHeader view={view} column="last" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((f) => (
                    <tr key={f.family}>
                      <th scope="row" data-label="Family" className="c-fam">
                        <Link className="main-cell" href={familyHref(f.family, view.period)}>{f.family}</Link>
                        <span className="sub sl-variants">
                          {plural(f.products, 'product')}
                          {f.needsReview ? <> · <span className="sl-check">Check name</span></> : null}
                          {f.hits.length ? <> · Matches {f.hits.slice(0, MAX_NAMES).join(', ')}{f.hits.length > MAX_NAMES ? ` +${f.hits.length - MAX_NAMES}` : ''}</>
                            : f.names.length ? <> · {f.names.join(', ')}{f.more ? `, +${f.more} more` : ''}</> : null}
                        </span>
                      </th>
                      <td data-label="Revenue" className="num money c-rev">{salesMoney(f.revenue)}</td>
                      {all ? null : (
                        <td data-label="Change" className="num c-change">
                          {f.trend === null ? <span className="muted">{f.revenue ? 'New' : '—'}</span> : <TrendChip trend={f.trend} title="Against the period before" />}
                          <span className="sub nowrap">{salesMoney(f.previousRevenue)} before</span>
                        </td>
                      )}
                      <td data-label="Units" className="num c-units">{units.format(f.units)}</td>
                      <td data-label="Customers" className="num c-custs">{f.customers}</td>
                      <td data-label="Last sold" className="nowrap c-last">{f.lastSold ? shortDate(f.lastSold) : <span className="muted">Never</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!rows.length ? (
                <div className="empty">
                  <strong>No product matches “{view.q}”</strong>
                  Check the spelling, or search for part of a name or a shade such as 7/0.
                  <div className="btn-row"><Link className="btn ghost small" href={listHref(view, { q: '' })}>Show all families</Link></div>
                </div>
              ) : null}
            </div>
            {rows.length ? (
              <p className="result-meta mi-inset" role="status" aria-live="polite">
                {plural(rows.length, 'family', 'families')}
                {view.q ? ` of ${families.length} matching “${view.q}”` : ''}
              </p>
            ) : null}
          </section>
        </>
      ) : null}
    </Shell>
  );
}
