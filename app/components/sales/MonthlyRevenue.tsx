// "Revenue per month" panel of the sales pages: one series (--series-1) as columns, with its table
// twin. Used by /sales and the product family page.

import { ChartTable, ColumnChart, type Series } from '../charts/Charts';
import { monthLabel } from '@/lib/dashboard';
import type { MonthRevenue } from '@/lib/sales';
import { salesMoney } from './SalesParts';

const REVENUE_SERIES: Series[] = [{ key: 'revenue', label: 'Revenue', color: 'var(--series-1)' }];

export function MonthlyRevenue({
  months,
  today,
  all,
  id,
  title = 'Revenue per month',
  label = 'Revenue per month, EUR excl. VAT',
}: {
  months: MonthRevenue[];
  today: string;
  /** All time: every month with sales; otherwise whole calendar months with the current one partial. */
  all: boolean;
  /** Id of the heading (unique on the page). */
  id: string;
  title?: string;
  /** Accessible name of the chart. */
  label?: string;
}) {
  if (!months.length) return null;
  const year = Number(today.slice(0, 4));
  const current = today.slice(0, 7);
  // A rolling period can start in the month before the first column: sales there are in the totals but not in the chart.
  if (months.every((m) => m.revenue === 0)) {
    return (
      <section className="panel" aria-labelledby={id}>
        <div className="panel-head"><div><h2 id={id}>{title}</h2></div></div>
        <p className="muted">No sales in the months shown ({monthLabel(months[0].month, year)} to {monthLabel(months[months.length - 1].month, year)}).</p>
      </section>
    );
  }
  return (
    <section className={`panel sl-months${months.length > 12 ? ' is-sparse' : ''}`} aria-labelledby={id}>
      <div className="panel-head">
        <div>
          <h2 id={id}>{title}</h2>
          <p>{all ? 'Every month with sales.' : 'Whole calendar months; this month so far.'}</p>
        </div>
      </div>
      <ColumnChart
        label={label}
        categories={months.map((m, i) => ({
          key: m.month,
          label: monthLabel(m.month, year),
          current: m.month === current,
          // Over 12 months: name every third month (counted back from this month), so the labels never crowd.
          axisLabel: months.length > 12 && (months.length - 1 - i) % 3 !== 0 ? '' : undefined,
        }))}
        series={REVENUE_SERIES}
        values={Object.fromEntries(months.map((m) => [m.month, { revenue: m.revenue }]))}
        format={salesMoney}
        caps={months.length <= 12}
        height={180}
      />
      <ChartTable>
        <table>
          <caption className="visually-hidden">{title}</caption>
          <thead><tr><th scope="col">Month</th><th scope="col" className="num">Revenue</th><th scope="col" className="num">Invoices</th></tr></thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <th scope="row">{monthLabel(m.month, year)}</th>
                <td className="num money">{salesMoney(m.revenue)}</td>
                <td className="num">{m.invoices}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ChartTable>
    </section>
  );
}
