import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../components/Shell';
import { UI } from '../components/NavIcon';
import { BarList, ChartTable } from '../components/charts/Charts';
import { MonthlyRevenue } from '../components/sales/MonthlyRevenue';
import { BigMoney } from '../components/invoices/Dashboard';
import { CountCard, plural } from '../components/money-in/MoneyIn';
import {
  NoSalesData,
  PeriodTabs,
  ReorderBadge,
  SALES_CURRENCY,
  TrendChip,
  daysAgo,
  familyHref,
  gapText,
  salesMoney,
  salesQuery,
} from '../components/sales/SalesParts';
import { publicErrorMessage } from '@/lib/errors';
import { shortDate, todayIso } from '@/lib/format';
import { can } from '@/lib/permissions';
import { getSalesOverview, isSalesSchemaMissing, type SalesOverview } from '@/lib/sales';
import { DEFAULT_SALES_PERIOD, SALES_PERIOD_LABELS, parseSalesPeriod, type SalesPeriod } from '@/lib/sales-logic';
import { getCurrentUser } from '@/lib/session-server';
import { getTodayTasks, type TodayData } from '@/lib/today';
import { isMoneyReason, reasonText, todayEmptyText, todaySummary, wholeEuros } from '@/lib/today-logic';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sales' };

type SearchParams = Promise<{ period?: string | string[] }>;

const TITLE = 'Sales';
const SUBTITLE = 'What salons buy and who to call. Amounts in EUR excl. VAT.';

const UNITS = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 0 });

const periodHref = (period: SalesPeriod) => `/sales${salesQuery({ period }, { period: DEFAULT_SALES_PERIOD })}`;
const customersHref = (period: SalesPeriod, status?: string) =>
  `/sales/customers${salesQuery({ status, period }, { period: DEFAULT_SALES_PERIOD })}`;

function share(part: number, whole: number) {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '';
}

function FamiliesPanel({ data, period }: { data: SalesOverview; period: SalesPeriod }) {
  const families = data.topFamilies;
  return (
    <section className="panel" aria-labelledby="sales-families-title">
      <div className="panel-head">
        <div>
          <h2 id="sales-families-title">Top product families</h2>
          <p>Product lines only, shipping left out.</p>
        </div>
        <Link className="btn quiet small" href={`/sales/products${salesQuery({ period }, { period: DEFAULT_SALES_PERIOD })}`}>All products</Link>
      </div>
      {families.length ? (
        <>
          <BarList
            label="Revenue per product family"
            format={salesMoney}
            items={families.map((f) => ({
              key: f.family,
              label: f.family,
              href: familyHref(f.family, period),
              value: salesMoney(f.revenue),
              note: share(f.revenue, data.productRevenue),
              parts: [{ key: 'revenue', label: 'Revenue', value: f.revenue, color: 'var(--series-1)' }],
            }))}
          />
          <ChartTable>
            <table>
              <caption className="visually-hidden">Top product families</caption>
              <thead><tr><th scope="col">Family</th><th scope="col" className="num">Revenue</th><th scope="col" className="num">Units</th><th scope="col" className="num">Customers</th></tr></thead>
              <tbody>
                {families.map((f) => (
                  <tr key={f.family}>
                    <th scope="row"><Link href={familyHref(f.family, period)}>{f.family}</Link></th>
                    <td className="num money">{salesMoney(f.revenue)}</td>
                    <td className="num">{f.units}</td>
                    <td className="num">{f.customers}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ChartTable>
        </>
      ) : (
        <p className="muted">No products sold in this period.</p>
      )}
    </section>
  );
}

/** Salons shown in the "Call these salons" panel (the full list is on /today). */
const CALL_PANEL_SHOWN = 8;

/** "Call these salons", ranked like the Today list: most money at risk first. */
function TodayCallPanel({ today }: { today: TodayData }) {
  const rows = today.tasks.slice(0, CALL_PANEL_SHOWN);
  return (
    <section className="panel flush" aria-labelledby="sales-call-title">
      <div className="panel-head mi-list-head">
        <div>
          <h2 id="sales-call-title">Call these salons</h2>
          {/* With nobody to call the box below says so: no second "Nobody to call" here. */}
          <p>{today.tasks.length ? todaySummary(today.tasks.length, today.totalScore) : 'Ranked like the Today list: most money at risk first.'}</p>
        </div>
        <Link className="btn quiet small" href="/today">Open today&apos;s list</Link>
      </div>
      {rows.length ? (
        <div className="table-wrap cards mi-flush-table sl-call-list td-call-list">
          <table>
            <caption className="visually-hidden">Salons to call, most money at risk first</caption>
            <thead>
              <tr>
                <th scope="col">Customer</th>
                <th scope="col">Why</th>
                <th scope="col" className="num">At risk</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.key}>
                  <th scope="row" data-label="Customer" className="cell-clip c-cust">
                    {t.href ? <Link className="main-cell" href={t.href}>{t.name}</Link> : <span className="main-cell">{t.name}</span>}
                    {t.code ? <span className="sub mono">{t.code}</span> : null}
                  </th>
                  <td data-label="Why" className="c-why">
                    {t.reasons[0] ? (
                      <span className={isMoneyReason(t.reasons[0]) ? 'td-money-text' : undefined}>{reasonText(t.reasons[0], today.today)}</span>
                    ) : null}
                    {t.reasons.length > 1 ? <span className="sub">and {plural(t.reasons.length - 1, 'more reason')}</span> : null}
                  </td>
                  <td data-label="At risk" className="num money c-rev">{wholeEuros(t.score)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty mi-inset">
          <strong>Nobody to call</strong>
          {todayEmptyText(today.hiddenCount)}
        </div>
      )}
      {today.tasks.length > rows.length ? (
        <p className="result-meta mi-inset">
          <Link href="/today">See all {today.tasks.length} on today&apos;s list</Link>
        </p>
      ) : null}
    </section>
  );
}

/** The old ranking (time to reorder first, biggest customers first), only when the Today list could not load. */
function CallPanel({ data, period }: { data: SalesOverview; period: SalesPeriod }) {
  const rows = data.toCall;
  const waiting = data.statusCounts.due + data.statusCounts.lapsed;
  return (
    <section className="panel flush" aria-labelledby="sales-call-title">
      <div className="panel-head mi-list-head">
        <div>
          <h2 id="sales-call-title">Call these salons</h2>
          <p>Time to reorder first, then stopped buying. Biggest customers first.</p>
        </div>
        {waiting > rows.length ? <Link className="btn quiet small" href={customersHref(period)}>See all {waiting}</Link> : null}
      </div>
      {rows.length ? (
        <div className="table-wrap cards mi-flush-table sl-call-list">
          <table>
            <caption className="visually-hidden">Customers to call</caption>
            <thead>
              <tr>
                <th scope="col">Customer</th>
                <th scope="col">Status</th>
                <th scope="col">Last order</th>
                <th scope="col" className="num">Revenue, all time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.key}>
                  <th scope="row" data-label="Customer" className="cell-clip c-cust">
                    {c.href ? <Link className="main-cell" href={c.href}>{c.name}</Link> : <span className="main-cell">{c.name}</span>}
                    {c.code ? <span className="sub mono">{c.code}</span> : null}
                  </th>
                  <td data-label="Status" className="c-status"><ReorderBadge status={c.status} /></td>
                  <td data-label="Last order" className="c-last">
                    {shortDate(c.lastOrder)}
                    <span className="sub">{daysAgo(c.daysSinceLast)}, usually {gapText(c.usualGapDays).toLowerCase()}</span>
                  </td>
                  <td data-label="Revenue, all time" className="num money c-rev">{salesMoney(c.totalRevenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty mi-inset">
          <strong>Nobody to call</strong>
          Every customer ordered within their usual time.
        </div>
      )}
    </section>
  );
}

function ReviewPanel({ data, period }: { data: SalesOverview; period: SalesPeriod }) {
  const items = data.needsReview;
  const more = Math.max(0, data.needsReviewCount - items.length);
  return (
    <section className="panel" aria-labelledby="sales-review-title">
      <div className="panel-head">
        <div>
          <h2 id="sales-review-title">Products to check</h2>
          <p>Names read from invoices that need a check of name or family.</p>
        </div>
      </div>
      {items.length ? (
        <ul className="sl-list">
          {items.map((p) => (
            <li key={p.productId ?? p.name}>
              <span className="sl-list-main">
                {p.lines > 0 ? <Link className="strong" href={familyHref(p.family, period)}>{p.name}</Link> : <span className="strong">{p.name}</span>}
                {p.family !== p.name ? <span className="sub">Family {p.family}</span> : null}
              </span>
              <span className="sl-list-side">
                <span>{plural(p.lines, 'line')}</span>
                <span className="sub">{p.lastSold ? `Last sold ${shortDate(p.lastSold)}` : 'Not sold yet'}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nothing to check.</p>
      )}
      {more > 0 ? <p className="chart-note">And {plural(more, 'more product')} to check.</p> : null}
      {data.unmatchedLines ? (
        <p className="chart-note">{plural(data.unmatchedLines, 'product line')} could not be matched to a product yet.</p>
      ) : null}
    </section>
  );
}

/** The Today list for the call panel, or null (any error is logged; the panel then uses the old ranking). */
async function loadTodayTasks(today: string): Promise<TodayData | null> {
  try {
    const data = await getTodayTasks(today);
    return data.salesAvailable ? data : null;
  } catch (caught) {
    publicErrorMessage(caught, 'Could not rank the calls', 'page /sales today list');
    return null;
  }
}

export default async function SalesPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const period = parseSalesPeriod(params.period);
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
  let data: SalesOverview | null = null;
  let missing = false;
  let error: string | null = null;
  // The call panel is ranked like the Today list; if that fails the panel falls back to the old ranking.
  const todayTasks = loadTodayTasks(today);
  try {
    data = await getSalesOverview(period, today);
  } catch (caught) {
    if (isSalesSchemaMissing(caught)) missing = true;
    else error = publicErrorMessage(caught, 'Could not load data from the database', 'page /sales');
  }
  const todayData = await todayTasks;

  const empty = missing || (data !== null && data.customerCount === 0);
  const all = period === 'all';

  return (
    <Shell title={TITLE} subtitle={SUBTITLE}>
      {error ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head"><h2>Sales could not be loaded</h2></div>
          <div className="msg">{error}</div>
        </div>
      ) : null}

      {empty ? <NoSalesData /> : null}

      {data && !empty ? (
        <>
          <div className="sl-toolbar">
            <PeriodTabs period={period} hrefFor={periodHref} />
            <span className="sl-toolbar-note">{data.range.from ? `${SALES_PERIOD_LABELS[period]}, since ${shortDate(data.range.from)}` : data.months.length ? `Since ${shortDate(`${data.months[0].month}-01`)}` : ''}</span>
          </div>

          <section className="kpis" aria-label="Sales totals">
            <CountCard
              label="Revenue"
              icon={UI.trend}
              tone="primary"
              value={<BigMoney amount={data.revenue} currency={SALES_CURRENCY} />}
              hint={
                all ? (
                  'Excl. VAT, shipping included'
                ) : (
                  <span className="sl-kpi-trend">
                    <TrendChip trend={data.trend} title="Against the period before" />
                    <span>{salesMoney(data.previousRevenue)} the period before</span>
                  </span>
                )
              }
            />
            <CountCard
              label="Invoices"
              icon={UI.inbox}
              value={data.invoices}
              hint={all ? `${UNITS.format(data.units)} product units sold` : `${data.previousInvoices} the period before`}
            />
            <CountCard
              label="Active buyers"
              icon={UI.check}
              value={data.activeBuyers}
              hint={all ? 'Customers with an order' : `Bought in this period; ${data.previousBuyers} the period before`}
            />
            <CountCard
              label="Time to reorder"
              icon={UI.clock}
              tone={data.statusCounts.due ? 'warn' : undefined}
              value={data.statusCounts.due}
              hint={`Past their usual gap. ${data.statusCounts.lapsed} stopped buying.`}
              foot={
                data.statusCounts.due ? (
                  <Link href={customersHref(period, 'due')}>Show them</Link>
                ) : data.statusCounts.lapsed ? (
                  <Link href={customersHref(period, 'lapsed')}>Show who stopped</Link>
                ) : null
              }
            />
          </section>

          <div className="grid-3-2">
            <MonthlyRevenue months={data.months} today={today} all={all} id="sales-months-title" />
            <FamiliesPanel data={data} period={period} />
          </div>

          <div className="grid-3-2">
            {todayData ? <TodayCallPanel today={todayData} /> : <CallPanel data={data} period={period} />}
            <ReviewPanel data={data} period={period} />
          </div>
        </>
      ) : null}
    </Shell>
  );
}
