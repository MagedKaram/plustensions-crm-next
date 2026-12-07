// One product family: totals for the period, revenue per month, its products (shade / size), who buys
// it and who stopped buying it. URL: /sales/products/family?name=<family>&period=<period>. The name is
// a query parameter because family names can contain "/".

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Shell } from '../../../components/Shell';
import { UI } from '../../../components/NavIcon';
import { BigMoney } from '../../../components/invoices/Dashboard';
import { CountCard, plural } from '../../../components/money-in/MoneyIn';
import { MonthlyRevenue } from '../../../components/sales/MonthlyRevenue';
import {
  NoSalesData,
  PeriodTabs,
  ReorderBadge,
  SALES_CURRENCY,
  TrendChip,
  daysAgo,
  familyHref,
  salesMoney,
} from '../../../components/sales/SalesParts';
import { publicErrorMessage } from '@/lib/errors';
import { shortDate, todayIso } from '@/lib/format';
import { can } from '@/lib/permissions';
import { getSalesFamily, isSalesSchemaMissing, type FamilyCustomer, type SalesFamily } from '@/lib/sales';
import { SALES_PERIOD_LABELS, daysBetween, parseFamily, parseSalesPeriod, type SalesPeriod } from '@/lib/sales-logic';
import { getCurrentUser } from '@/lib/session-server';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<{ name?: string | string[]; period?: string | string[] }>;

const TRAIL = [{ href: '/sales/products', label: 'Sales products' }];
const SUBTITLE = 'Product family. Product lines only, EUR excl. VAT.';

/** Customers listed in the buyers table (the most recent buyers first). */
const MAX_BUYERS = 100;

const UNITS = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 1 });

export async function generateMetadata({ searchParams }: { searchParams: SearchParams }): Promise<Metadata> {
  const family = parseFamily((await searchParams).name);
  return { title: family ? `${family} - Sales products` : 'Product family' };
}

function NoAccess() {
  return (
    <Shell title="Product family" trail={TRAIL}>
      <div className="panel error-panel" role="alert">
        <div className="panel-head"><h2>No access</h2></div>
        <div className="msg">Your role cannot view sales.</div>
      </div>
    </Shell>
  );
}

function CustomerName({ c }: { c: FamilyCustomer }) {
  return c.href ? <Link className="main-cell" href={c.href}>{c.name}</Link> : <span className="main-cell">{c.name}</span>;
}

function VariantsPanel({ data, all }: { data: SalesFamily; all: boolean }) {
  return (
    <section className="panel flush" aria-labelledby="family-variants-title">
      <div className="panel-head mi-list-head">
        <div>
          <h2 id="family-variants-title">Shades and sizes</h2>
          <p>{plural(data.variants.length, 'product')} in this family, most revenue first.</p>
        </div>
      </div>
      <div className="table-wrap cards mi-flush-table sl-var-list">
        <table>
          <caption className="visually-hidden">Products in {data.family}</caption>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="num">Units</th>
              <th scope="col" className="num">Revenue</th>
              <th scope="col" className="num" title="Customers who bought it in the period">Buyers</th>
            </tr>
          </thead>
          <tbody>
            {data.variants.map((v) => (
              <tr key={v.productId ?? v.name}>
                <th scope="row" data-label="Product" className="c-fam">
                  <span className="main-cell" title={v.name}>{v.variant || v.name}</span>
                  <span className="sub sl-variants">
                    {v.needsReview ? <><span className="sl-check">Check name</span> · </> : null}
                    {v.lastSold ? `Last sold ${shortDate(v.lastSold)}` : 'Not sold yet'}
                  </span>
                </th>
                <td data-label="Units" className="num">
                  {UNITS.format(v.units)}
                  {all ? null : <span className="sub nowrap">{UNITS.format(v.totalUnits)} all time</span>}
                </td>
                <td data-label="Revenue" className="num money">{salesMoney(v.revenue)}</td>
                <td data-label="Buyers" className="num">{v.customers}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="result-meta mi-inset">Units, revenue and customers: {SALES_PERIOD_LABELS[data.range.period].toLowerCase()}.</p>
    </section>
  );
}

function BuyersPanel({ data, today }: { data: SalesFamily; today: string }) {
  const shown = data.customers.slice(0, MAX_BUYERS);
  return (
    <section className="panel flush" aria-labelledby="family-buyers-title">
      <div className="panel-head mi-list-head">
        <div>
          <h2 id="family-buyers-title">Customers who buy it</h2>
          <p>All time, last bought first.</p>
        </div>
      </div>
      <div className="table-wrap cards mi-flush-table sl-fam-cust">
        <table>
          <caption className="visually-hidden">Customers who bought {data.family}</caption>
          <thead>
            <tr>
              <th scope="col">Customer</th>
              <th scope="col">Last bought</th>
              <th scope="col" className="num">Times</th>
              <th scope="col" className="num">Units</th>
              <th scope="col" className="num">Revenue</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.key}>
                <th scope="row" data-label="Customer" className="cell-clip c-cust">
                  <CustomerName c={c} />
                  <span className="sub sl-cust-meta">
                    {c.code ? <span className="mono">{c.code}</span> : null}
                    <ReorderBadge status={c.status} />
                  </span>
                </th>
                <td data-label="Last bought" className="nowrap c-last">
                  {c.lastBought ? shortDate(c.lastBought) : <span className="muted">Only returns</span>}
                  {c.stopped ? (
                    <span className="sub"><span className="badge sl-status is-lapsed">Stopped</span></span>
                  ) : c.lastBought ? (
                    <span className="sub">{daysAgo(Math.max(0, daysBetween(c.lastBought, today)))}</span>
                  ) : null}
                </td>
                <td data-label="Times bought" className="num c-times">{c.timesBought}</td>
                <td data-label="Units" className="num">{UNITS.format(c.units)}</td>
                <td data-label="Revenue" className="num money">{salesMoney(c.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="result-meta mi-inset">
        {data.customers.length > shown.length
          ? `The ${shown.length} most recent of ${data.customers.length} customers. `
          : `${plural(data.customers.length, 'customer')}. `}
        Times bought counts invoices; revenue is all time.
      </p>
    </section>
  );
}

function StoppedPanel({ data }: { data: SalesFamily }) {
  const rows = data.stoppedCustomers;
  return (
    <section className={`panel${rows.length ? ' sl-stopped' : ''}`} id="stopped" aria-labelledby="family-stopped-title">
      <div className="panel-head">
        <div>
          <h2 id="family-stopped-title">Stopped buying it</h2>
          <p>
            Bought it regularly, then left it out of several orders in a row (unlikely by chance), while they still order
            other things.
          </p>
        </div>
      </div>
      {rows.length ? (
        <ul className="sl-list">
          {rows.map((c) => (
            <li key={c.key}>
              <span className="sl-list-main">
                <CustomerName c={c} />
                <span className="sub">On {c.orderDays} of {plural(c.habitOrders, 'order')}, not on the last {c.missedOrders}; {salesMoney(c.revenue)} in all</span>
              </span>
              <span className="sl-list-side">
                <span>{c.lastBought ? `Last ${shortDate(c.lastBought)}` : 'Not bought'}</span>
                <span className="sub">Last order {shortDate(c.customerLastOrder)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nobody stopped buying this family.</p>
      )}
    </section>
  );
}

export default async function SalesFamilyPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const family = parseFamily(params.name);
  if (!family) notFound();
  const period: SalesPeriod = parseSalesPeriod(params.period);
  const user = await getCurrentUser();
  if (!user || !can(user.role, 'sales.view')) return <NoAccess />;

  const today = todayIso();
  let data: SalesFamily | null = null;
  let missing = false;
  let error: string | null = null;
  try {
    data = await getSalesFamily(family, period, today);
  } catch (caught) {
    if (isSalesSchemaMissing(caught)) missing = true;
    else error = publicErrorMessage(caught, 'Could not load data from the database', 'page /sales/products/family');
  }

  if (error || missing) {
    return (
      <Shell title={family} subtitle={SUBTITLE} trail={TRAIL}>
        {error ? (
          <div className="panel error-panel" role="alert">
            <div className="panel-head"><h2>The product family could not be loaded</h2></div>
            <div className="msg">{error}</div>
          </div>
        ) : (
          <NoSalesData />
        )}
      </Shell>
    );
  }
  if (!data) notFound();

  const name = data.family;
  const all = period === 'all';
  const from = data.range.from;
  const buyers = data.customers.filter((c) => c.lastBought && (!from || c.lastBought >= from)).length;
  const totalUnits = data.variants.reduce((sum, v) => sum + v.totalUnits, 0);
  const stopped = data.stoppedCustomers.length;

  return (
    <Shell
      title={data.family}
      subtitle={SUBTITLE}
      trail={TRAIL}
      actions={<Link className="btn ghost" href={`/sales/products?q=${encodeURIComponent(data.family)}`}>All products</Link>}
    >
      <div className="sl-toolbar">
        <PeriodTabs period={period} hrefFor={(p) => familyHref(name, p)} />
        <span className="sl-toolbar-note">{from ? `${SALES_PERIOD_LABELS[period]}, since ${shortDate(from)}` : SALES_PERIOD_LABELS[period]}</span>
      </div>

      <section className="kpis" aria-label="Family totals">
        <CountCard
          label="Revenue"
          icon={UI.trend}
          tone="primary"
          value={<BigMoney amount={data.revenue} currency={SALES_CURRENCY} />}
          hint={
            all ? (
              'Excl. VAT, product lines only'
            ) : (
              <span className="sl-kpi-trend">
                <TrendChip trend={data.trend} title="Against the period before" />
                <span>{salesMoney(data.previousRevenue)} the period before</span>
              </span>
            )
          }
        />
        <CountCard
          label="Units sold"
          icon={UI.inbox}
          value={UNITS.format(data.units)}
          hint={all ? `${plural(data.variants.length, 'product')} in the family` : `${UNITS.format(totalUnits)} all time`}
        />
        <CountCard
          label="Customers"
          icon={UI.check}
          value={buyers}
          hint={all ? 'Bought it at least once' : `Bought it in this period; ${data.customers.length} all time`}
        />
        <CountCard
          label="Stopped buying it"
          icon={UI.clock}
          tone={stopped ? 'warn' : undefined}
          value={stopped}
          hint={stopped ? 'Still order other products' : 'Nobody stopped'}
          foot={stopped ? <a href="#stopped">Show them</a> : null}
        />
      </section>

      <div className="grid-3-2 sl-fam-top">
        {data.months.length ? (
          <MonthlyRevenue months={data.months} today={today} all={all} id="family-months-title" label={`Revenue per month of ${data.family}, EUR excl. VAT`} />
        ) : (
          <section className="panel" aria-labelledby="family-months-title">
            <div className="panel-head"><div><h2 id="family-months-title">Revenue per month</h2></div></div>
            <p className="muted">Not sold in this period.</p>
          </section>
        )}
        <StoppedPanel data={data} />
      </div>

      <div className="grid-3-2 sl-fam-lists">
        <BuyersPanel data={data} today={today} />
        <VariantsPanel data={data} all={all} />
      </div>
    </Shell>
  );
}
