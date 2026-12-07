// Top of the invoice page: four stat cards (the dark one is what is overdue) and two charts.
// Server components. Money is shown for one currency (the one with the most money); other currencies
// are named under the number, never added in.

import Link from 'next/link';
import { customerHref } from '@/lib/customers';
import { lastMonthKeys, mainCurrency, monthLabel, type MonthSplit, type OwingCustomer, type ReceivedSummary } from '@/lib/dashboard';
import { money, todayIso } from '@/lib/format';
import type { AgingBucket, AgingByCurrency, InvoiceStats } from '@/lib/invoice-list';
import { BarList, ChartTable, ColumnChart, Legend, Meter, SegmentedBar, Sparkline, type Series } from '../charts/Charts';
import { UI } from '../NavIcon';

type Amounts = Array<{ currency: string; amount: number }>;

const amountIn = (amounts: Amounts, currency: string) => amounts.find((a) => a.currency === currency)?.amount ?? 0;
const others = (amounts: Amounts, currency: string) => amounts.filter((a) => a.currency !== currency && a.amount);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Big card number: the currency code small in front, the amount on one line. */
export function BigMoney({ amount, currency }: { amount: number; currency: string }) {
  const text = money(amount, currency);
  const space = text.indexOf(' ');
  return (
    <span className="big-money">
      <span className="cur">{text.slice(0, space)}</span>
      {text.slice(space + 1)}
    </span>
  );
}

const OVERDUE_BUCKETS: Array<{ bucket: AgingBucket; label: string; color: string; darkText?: boolean }> = [
  { bucket: '1-30', label: '1-30 days', color: 'var(--ramp-4)' },
  { bucket: '31-60', label: '31-60 days', color: 'var(--ramp-3)' },
  { bucket: '61-90', label: '61-90 days', color: 'var(--ramp-2)', darkText: true },
  { bucket: '90+', label: '90+ days', color: 'var(--ramp-1)', darkText: true },
];

/** The currency the cards and charts use. */
export function dashboardCurrency(stats: InvoiceStats): string {
  return mainCurrency(stats.pendingAmounts.length ? stats.pendingAmounts : stats.paidAmounts);
}

function OtherCurrencies({ amounts, currency, suffix }: { amounts: Amounts; currency: string; suffix: string }) {
  const rest = others(amounts, currency);
  if (!rest.length) return null;
  return <span className="sub">Also {rest.map((a) => money(a.amount, a.currency)).join(', ')} {suffix}</span>;
}

export function InvoiceCards({
  stats,
  aging,
  split,
  received,
  sendingCount,
  currency,
}: {
  stats: InvoiceStats;
  aging: AgingByCurrency[];
  split: MonthSplit[];
  received: ReceivedSummary;
  sendingCount: number;
  currency: string;
}) {
  const overdueAmount = amountIn(stats.overdueAmounts, currency);
  const line = aging.find((a) => a.currency === currency);
  const overdueCount = line ? OVERDUE_BUCKETS.reduce((sum, b) => sum + line.buckets[b.bucket].count, 0) : stats.overdue;
  const pendingAmount = amountIn(stats.pendingAmounts, currency);
  const collected = stats.total ? Math.round((stats.paid / stats.total) * 100) : 0;

  const today = todayIso();
  const keys = lastMonthKeys(today, 6);
  const monthTotal = (key: string) => {
    const row = split.find((r) => r.monthKey === key && r.currency === currency);
    return row ? row.paid + row.open + row.overdue + row.other : 0;
  };
  // Same currency as the amount next to it: a count across currencies would not match that amount.
  const monthCount = (key: string) => split.filter((r) => r.monthKey === key && r.currency === currency).reduce((s, r) => s + r.count, 0);
  const totals = keys.map(monthTotal);
  const thisMonth = totals[totals.length - 1];
  const lastMonth = totals[totals.length - 2] ?? 0;

  const receivedHere = received.thisMonth.find((r) => r.currency === currency);
  const receivedOthers = received.thisMonth.filter((r) => r.currency !== currency);

  return (
    <section className="kpis has-hero" aria-label="Invoice totals">
      <div className="kpi hero">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.alert}</span>
          <span className="kpi-label">Overdue</span>
        </div>
        <div className="kpi-value"><BigMoney amount={overdueAmount} currency={currency} /></div>
        <div className="kpi-hint">{plural(overdueCount, 'invoice')} past the due date</div>
        <OtherCurrencies amounts={stats.overdueAmounts} currency={currency} suffix="overdue" />
        {line && overdueAmount > 0 ? (
          <div className="kpi-body">
            <SegmentedBar
              label={`Overdue ${currency} by days late`}
              parts={OVERDUE_BUCKETS.map((b) => ({
                key: b.bucket,
                label: b.label,
                value: line.buckets[b.bucket].amount,
                color: b.color,
                darkText: b.darkText,
                display: money(line.buckets[b.bucket].amount, currency),
              }))}
            />
          </div>
        ) : (
          <p className="kpi-hint">Nothing is past its due date.</p>
        )}
        <div className="kpi-foot">
          <span>{stats.overdueNoEmail ? `${plural(stats.overdueNoEmail, 'invoice')} without email` : 'Days past the due date'}</span>
          {stats.overdue ? <Link href="/?status=overdue&sort=overdue&dir=desc">Show overdue invoices</Link> : null}
        </div>
      </div>

      <div className="kpi is-primary">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.coins}</span>
          <span className="kpi-label">Still to collect</span>
        </div>
        <div className="kpi-value"><BigMoney amount={pendingAmount} currency={currency} /></div>
        <div className="kpi-hint">
          {plural(stats.pending, 'open invoice')}
          {stats.pendingNoEmail ? `, ${stats.pendingNoEmail} without email` : ''}
          <OtherCurrencies amounts={stats.pendingAmounts} currency={currency} suffix="open" />
        </div>
        <div className="kpi-foot" style={{ display: 'block' }}>
          <Meter value={stats.paid} max={stats.total} tone="good" label="Share of invoices paid" left="Paid so far" right={`${collected}% of ${stats.total}`} />
          {sendingCount ? <Link className="sub" href="/?status=sending" style={{ marginTop: 8 }}>{plural(sendingCount, 'invoice')} still being sent</Link> : null}
        </div>
      </div>

      <div className="kpi is-success">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.check}</span>
          <span className="kpi-label">{received.available ? 'Received this month' : 'Received in total'}</span>
        </div>
        {received.available ? (
          <>
            <div className="kpi-value"><BigMoney amount={receivedHere?.amount ?? 0} currency={currency} /></div>
            <div className="kpi-hint">
              {plural(receivedHere?.count ?? 0, 'payment')} by payment date
              {receivedOthers.length ? <span className="sub">Also {receivedOthers.map((r) => money(r.amount, r.currency)).join(', ')}</span> : null}
              {stats.paidAmounts.length ? <span className="sub">{stats.paidAmounts.map((a) => money(a.amount, a.currency)).join(', ')} received in total</span> : null}
            </div>
          </>
        ) : (
          <>
            <div className="kpi-value"><BigMoney amount={amountIn(stats.paidAmounts, currency)} currency={currency} /></div>
            <div className="kpi-hint">
              {plural(stats.paid, 'paid invoice')}
              <OtherCurrencies amounts={stats.paidAmounts} currency={currency} suffix="received" />
            </div>
          </>
        )}
        <div className="kpi-foot">
          <span>{stats.paid} paid in total</span>
          <Link href="/?status=paid">Show paid</Link>
        </div>
      </div>

      <div className="kpi">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.trend}</span>
          <span className="kpi-label">Invoiced this month</span>
        </div>
        <div className="kpi-value"><BigMoney amount={thisMonth} currency={currency} /></div>
        <div className="kpi-hint">
          {plural(monthCount(keys[keys.length - 1]), 'invoice')}
          {' so far'}
          <span className="sub">{monthLabel(keys[keys.length - 2])}: {money(lastMonth, currency)}</span>
        </div>
        <div className="kpi-foot" style={{ display: 'block' }}>
          <Sparkline values={totals} />
        </div>
      </div>
    </section>
  );
}

const SPLIT_SERIES: Series[] = [
  { key: 'paid', label: 'Paid', color: 'var(--series-1)' },
  { key: 'open', label: 'Not due yet', color: 'var(--series-2)' },
  { key: 'overdue', label: 'Overdue', color: 'var(--chart-overdue)' },
];
/** Counted invoices that are neither paid nor pending; only drawn when there are any. */
const OTHER_SERIES: Series = { key: 'other', label: 'Failed or in review', color: 'var(--series-4)' };

export function MonthlyChart({ split, currency }: { split: MonthSplit[]; currency: string }) {
  const today = todayIso();
  const year = Number(today.slice(0, 4));
  const keys = lastMonthKeys(today, 6);
  const rows = keys.map((key) => split.find((r) => r.monthKey === key && r.currency === currency) ?? { monthKey: key, currency, paid: 0, open: 0, overdue: 0, other: 0, count: 0 });
  const values = Object.fromEntries(rows.map((r) => [r.monthKey, { paid: r.paid, open: r.open, overdue: r.overdue, other: r.other }]));
  const series = rows.some((r) => r.other) ? [...SPLIT_SERIES, OTHER_SERIES] : SPLIT_SERIES;
  const otherCurrencies = [...new Set(split.filter((r) => r.currency !== currency).map((r) => r.currency))];
  const fmt = (v: number) => money(v, currency);

  return (
    <section className="panel" aria-labelledby="monthly-title">
      <div className="panel-head">
        <div>
          <h2 id="monthly-title">Invoiced per month</h2>
          <p>{currency}, by invoice date. Colour shows where those invoices stand today.</p>
        </div>
      </div>
      <ColumnChart
        label={`Invoiced per month in ${currency}`}
        categories={keys.map((key, i) => ({ key, label: monthLabel(key, year), current: i === keys.length - 1 }))}
        series={series}
        values={values}
        format={fmt}
        caps
        height={190}
      />
      {otherCurrencies.length ? <p className="chart-note">Invoices in {otherCurrencies.join(', ')} are in the table.</p> : null}
      <ChartTable>
        <table>
          <caption className="visually-hidden">Invoiced per month and currency</caption>
          <thead><tr><th scope="col">Month</th><th scope="col">Currency</th><th scope="col" className="num">Paid</th><th scope="col" className="num">Not due yet</th><th scope="col" className="num">Overdue</th><th scope="col" className="num">Failed or in review</th><th scope="col" className="num">Invoices</th></tr></thead>
          <tbody>
            {keys.flatMap((key) => {
              const lines = split.filter((r) => r.monthKey === key);
              if (!lines.length) return [<tr key={key}><th scope="row">{monthLabel(key, year)}</th><td>{currency}</td><td className="num money">{money(0, currency)}</td><td className="num money">{money(0, currency)}</td><td className="num money">{money(0, currency)}</td><td className="num money">{money(0, currency)}</td><td className="num">0</td></tr>];
              return lines.map((r) => (
                <tr key={`${key}-${r.currency}`}>
                  <th scope="row">{monthLabel(key, year)}</th>
                  <td>{r.currency}</td>
                  <td className="num money">{money(r.paid, r.currency)}</td>
                  <td className="num money">{money(r.open, r.currency)}</td>
                  <td className="num money">{money(r.overdue, r.currency)}</td>
                  <td className="num money">{money(r.other, r.currency)}</td>
                  <td className="num">{r.count}</td>
                </tr>
              ));
            })}
          </tbody>
        </table>
      </ChartTable>
    </section>
  );
}

const OWING_SERIES: Series[] = [
  { key: 'overdue', label: 'Overdue', color: 'var(--chart-overdue)' },
  { key: 'open', label: 'Not due yet', color: 'var(--series-2)' },
];

export function OwingChart({ owing, currency, limit = 6 }: { owing: OwingCustomer[]; currency: string; limit?: number }) {
  const rows = owing.filter((r) => r.currency === currency).slice(0, limit);
  const fmt = (v: number) => money(v, currency);
  return (
    <section className="panel" aria-labelledby="owing-title">
      <div className="panel-head">
        <div>
          <h2 id="owing-title">Who owes the most</h2>
          <p>Open invoices in {currency}, most overdue first.</p>
        </div>
        <Link className="btn small ghost" href="/customers">All customers</Link>
      </div>
      {rows.length ? (
        <>
          <Legend series={OWING_SERIES} />
          <BarList
            label={`Customers with the most open money in ${currency}`}
            format={fmt}
            items={rows.map((r) => ({
              key: `${r.key}-${r.currency}`,
              label: r.customer_name || r.customer_code || r.customer_email || 'Unknown customer',
              href: customerHref({ customer_code: r.customer_code, customer_email: r.customer_email, customer_name: r.customer_name }) ?? undefined,
              value: fmt(r.overdue + r.open),
              note: r.maxDaysOverdue ? `${plural(r.maxDaysOverdue, 'day')} late` : plural(r.count, 'invoice'),
              parts: [
                { key: 'overdue', label: 'Overdue', value: r.overdue, color: 'var(--chart-overdue)' },
                { key: 'open', label: 'Not due yet', value: r.open, color: 'var(--series-2)' },
              ],
            }))}
          />
          <ChartTable>
            <table>
              <caption className="visually-hidden">Customers with the most open money</caption>
              <thead><tr><th scope="col">Customer</th><th scope="col" className="num">Overdue</th><th scope="col" className="num">Not due yet</th><th scope="col" className="num">Invoices</th><th scope="col" className="num">Most days late</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.key}-${r.currency}`}>
                    <th scope="row">{r.customer_name || r.customer_code || '—'}</th>
                    <td className="num money">{fmt(r.overdue)}</td>
                    <td className="num money">{fmt(r.open)}</td>
                    <td className="num">{r.count}</td>
                    <td className="num">{r.maxDaysOverdue || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ChartTable>
        </>
      ) : (
        <div className="empty"><strong>Nobody owes anything</strong>Every invoice in {currency} is paid.</div>
      )}
    </section>
  );
}
