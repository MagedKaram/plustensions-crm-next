// Above the expense list: this quarter's counted expenses (per currency) and where they went, by
// category. Server component; a failure here hides the row instead of breaking the list.

import { BigMoney } from '../invoices/Dashboard';
import { BarList, ChartTable } from '../charts/Charts';
import { UI } from '../NavIcon';

import { amountsOf, categoryLabel, countIn, leadingCurrency, plural, quarterRange } from './period';

import { EXPENSES } from '@/lib/accounting/kinds';
import { getRangeTotals, type CategoryTotals, type RangeTotals } from '@/lib/accounting/stats';
import { getExpenseCategoryTotals } from '@/lib/bank';
import { money, todayIso } from '@/lib/format';

const LIMIT = 6;

export async function ExpenseCategories() {
  const quarter = quarterRange(todayIso());
  let totals: RangeTotals[] = [];
  let categories: CategoryTotals[] = [];
  try {
    [totals, categories] = await Promise.all([
      getRangeTotals(EXPENSES, 'bookable', quarter.from, quarter.to),
      getExpenseCategoryTotals(quarter.from, quarter.to),
    ]);
  } catch {
    return null;
  }

  const amounts = amountsOf(totals, (t) => t.total);
  const currency = leadingCurrency(amounts);
  const main = amounts.find((a) => a.currency === currency)?.amount ?? 0;
  const others = amounts.filter((a) => a.currency !== currency && a.amount);
  const count = countIn(totals, currency, (t) => t.count);
  const vat = amountsOf(totals, (t) => t.vat).find((a) => a.currency === currency)?.amount ?? 0;

  const rows = categories.filter((c) => c.currency === currency).slice(0, LIMIT);
  const fmt = (v: number) => money(v, currency);
  const otherCurrencies = [...new Set(categories.filter((c) => c.currency !== currency).map((c) => c.currency))];

  return (
    <div className="grid-3-2 pt-expense-row">
      <section className="panel" aria-labelledby="exp-cat-title">
        <div className="panel-head">
          <div>
            <h2 id="exp-cat-title">Expenses by category</h2>
            <p>{`${quarter.label}, ${currency}, counted expenses only.`}</p>
          </div>
        </div>
        {rows.length ? (
          <>
            <BarList
              label={`Expenses by category in ${quarter.label}, ${currency}`}
              format={fmt}
              items={rows.map((r) => ({
                key: `${r.category ?? 'none'}-${r.currency}`,
                label: categoryLabel(r.category),
                value: fmt(Number(r.total)),
                note: plural(Number(r.count), 'expense'),
                parts: [{ key: 'total', label: 'Spent', value: Number(r.total), color: 'var(--series-1)' }],
              }))}
            />
            {otherCurrencies.length ? <p className="chart-note">{`Expenses in ${otherCurrencies.join(', ')} are in the table.`}</p> : null}
            <ChartTable>
              <table>
                <caption className="visually-hidden">{`Expenses by category, ${quarter.label}`}</caption>
                <thead>
                  <tr>
                    <th scope="col">Category</th>
                    <th scope="col">Currency</th>
                    <th scope="col" className="num">Spent</th>
                    <th scope="col" className="num">Expenses</th>
                  </tr>
                </thead>
                <tbody>
                  {categories.map((r) => (
                    <tr key={`${r.category ?? 'none'}-${r.currency}`}>
                      <th scope="row">{categoryLabel(r.category)}</th>
                      <td>{r.currency}</td>
                      <td className="num money">{money(r.total, r.currency)}</td>
                      <td className="num">{r.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ChartTable>
          </>
        ) : (
          <div className="empty">
            <strong>{`No expenses in ${quarter.label} yet`}</strong>
            Expenses dated in this quarter show up here by category.
          </div>
        )}
      </section>

      <section className="kpi is-primary pt-quarter-card" aria-labelledby="exp-quarter-title">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.coins}</span>
          <span className="kpi-label" id="exp-quarter-title">{`Spent in ${quarter.label}`}</span>
        </div>
        <div className="kpi-value">
          <BigMoney amount={main} currency={currency} />
        </div>
        <div className="kpi-hint">
          {`${plural(count, 'expense')} in ${currency} counted, ${money(vat, currency)} VAT`}
          {others.length ? <span className="sub">{`Also ${others.map((a) => money(a.amount, a.currency)).join(', ')}`}</span> : null}
        </div>
        <div className="kpi-foot">
          <span>Duplicates, invoices waiting for review and voided expenses are left out.</span>
        </div>
      </section>
    </div>
  );
}
