// Profit & loss per month or quarter of a year, per currency (lib/pnl.ts). Needs pnl.view.
// Numbers first (result, income, goods, expenses), then the month-by-month chart, the tables per
// currency and, collapsed at the end, how it is calculated. Currencies are never added together.

import type { Metadata } from 'next';
import Link from 'next/link';

import { NoPermissionPanel } from '../../components/AccountingReportPage';
import { BigMoney } from '../../components/invoices/Dashboard';
import { ChartTable, ColumnChart, SegmentedBar, type Series } from '../../components/charts/Charts';
import { NavIcon, UI } from '../../components/NavIcon';
import { ReportBigMoney, ReportLoadError, plural, signedMoney } from '../../components/reports/parts';
import { Shell } from '../../components/Shell';

import { reportPageUser } from '@/lib/accounting/page-access';
import { isCurrencyCode, reportMoney } from '@/lib/btw';
import { publicErrorMessage } from '@/lib/errors';
import { todayIso } from '@/lib/format';
import { canOpen } from '@/lib/nav';
import { can, type Role } from '@/lib/permissions';
import {
  getPnlOverview,
  parsePnlBasis,
  parsePnlGranularity,
  parsePnlYear,
  undatedRevenueText,
  type PnlBasis,
  type PnlCurrency,
  type PnlGranularity,
  type PnlLine,
  type PnlReport,
} from '@/lib/pnl';
import { MAX_REPORT_YEAR, MIN_REPORT_YEAR } from '@/lib/report-range';

export const metadata: Metadata = { title: 'Profit & loss' };

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const TITLE = 'Profit & loss';
const SUBTITLE = 'Income from customer invoices minus goods and expenses, per currency.';

const SERIES: Series[] = [
  { key: 'income', label: 'Income', color: 'var(--series-1)' },
  { key: 'goods', label: 'Goods', color: 'var(--series-2)' },
  { key: 'expenses', label: 'Expenses', color: 'var(--series-3)' },
];

const income = (line: PnlLine) => Math.round((line.revenueExcl + line.revenueVatUnknown) * 100) / 100;

/** "excl. VAT", or "excl. VAT where known" when some amounts are counted at their total. */
const vatBasis = (line: PnlLine) =>
  line.revenueVatUnknown > 0 || line.costsVatUnknown > 0 ? 'excl. VAT where known' : 'excl. VAT';

/** All amounts of a period are zero (nothing invoiced or booked). */
const isEmptyLine = (line: PnlLine) =>
  !line.revenueExcl && !line.revenueVatUnknown && !line.goods && !line.expenses && !line.outputVat && !line.inputVat;

function yearOptions(selected: number) {
  const current = Number(todayIso().slice(0, 4));
  const years = new Set<number>();
  for (let y = current; y >= Math.max(MIN_REPORT_YEAR, current - 6); y -= 1) years.add(y);
  if (selected >= MIN_REPORT_YEAR && selected <= MAX_REPORT_YEAR) years.add(selected);
  return [...years].sort((a, b) => b - a);
}

function exportHref(report: PnlReport) {
  const params = new URLSearchParams({ year: String(report.year), by: report.granularity, basis: report.basis });
  return `/reports/pnl/export?${params.toString()}`;
}

function pnlHref(year: number, by: PnlGranularity, basis: PnlBasis) {
  return `/reports/pnl?${new URLSearchParams({ year: String(year), by, basis }).toString()}`;
}

export default async function PnlPage({ searchParams }: Props) {
  // No session: to /login (back here afterwards) instead of a "no permission" panel.
  const user = await reportPageUser('/reports/pnl');
  if (!can(user.role, 'pnl.view')) {
    return (
      <Shell title={TITLE} subtitle={SUBTITLE}>
        <NoPermissionPanel permission="pnl.view" />
      </Shell>
    );
  }

  const params = await searchParams;
  const year = parsePnlYear(params.year);
  const granularity = parsePnlGranularity(Array.isArray(params.by) ? params.by[0] : params.by);
  const basis = parsePnlBasis(Array.isArray(params.basis) ? params.basis[0] : params.basis);

  let report: PnlReport | null = null;
  let months: PnlCurrency[] = [];
  let error: string | null = null;
  try {
    ({ report, months } = await getPnlOverview(year, granularity, basis));
  } catch (e) {
    error = publicErrorMessage(e, 'Could not load the profit & loss report', 'page /reports/pnl');
  }

  return (
    <Shell
      title={TITLE}
      subtitle={SUBTITLE}
      actions={
        report ? (
          <a className="btn ghost" href={exportHref(report)}>
            {UI.download}
            Download CSV
          </a>
        ) : null
      }
    >
      <div className="pt-reports">
        <form method="get" className="rpt-toolbar no-print" aria-label="Profit and loss period">
          <label className="rpt-field">
            Year
            <select name="year" defaultValue={String(year)}>
              {yearOptions(year).map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
          <label className="rpt-field">
            Show per
            <select name="by" defaultValue={granularity}>
              <option value="quarter">Quarter</option>
              <option value="month">Month</option>
            </select>
          </label>
          <label className="rpt-field rpt-wide">
            Count income by
            <select name="basis" defaultValue={basis}>
              <option value="invoiced">Invoice date</option>
              <option value="paid">Payment date (paid only)</option>
            </select>
          </label>
          <button className="btn" type="submit">
            Show report
          </button>
        </form>

        {error || !report ? (
          <ReportLoadError title="The profit & loss report could not be loaded" message={error} />
        ) : (
          <PnlBody report={report} months={months} role={user.role} />
        )}
      </div>
    </Shell>
  );
}

function PnlBody({ report, months, role }: { report: PnlReport; months: PnlCurrency[]; role: Role }) {
  const [main, ...others] = report.currencies;
  return (
    <>
      <Warnings report={report} />

      {main ? (
        <>
          <PnlCards report={report} main={main} others={others} role={role} />
          <div className="grid-3-2">
            <MonthChart report={report} months={months} currency={main.currency} others={others.map((c) => c.currency)} />
            <CostsAndVat data={main} />
          </div>
          {report.currencies.map((cur) => (
            <PnlTable key={cur.currency} data={cur} granularity={report.granularity} single={report.currencies.length === 1} />
          ))}
        </>
      ) : (
        <div className="empty" style={{ marginBottom: 18 }}>
          <strong>Nothing to show for {report.year}</strong>
          No customer invoices or bookable goods and expenses fall in this year
          {report.basis === 'paid' ? ' (income counted by payment date)' : ''}.
          <div className="btn-row">
            <Link className="btn ghost small" href={pnlHref(report.year - 1, report.granularity, report.basis)}>
              Show {report.year - 1}
            </Link>
            {report.basis === 'paid' ? (
              <Link className="btn ghost small" href={pnlHref(report.year, report.granularity, 'invoiced')}>
                Count by invoice date
              </Link>
            ) : null}
          </div>
        </div>
      )}

      <Explanation report={report} />
    </>
  );
}

function Warnings({ report }: { report: PnlReport }) {
  const undated = report.undatedRevenue;
  const undatedCount = undated.reduce((sum, row) => sum + row.count, 0);
  return (
    <>
      {!report.invoiceVatColumns ? (
        <div className="alert warn" role="status">
          {UI.alert}
          <div>
            <strong>Customer invoices have no VAT split yet.</strong> Run the n8n workflow &ldquo;DB Migrations v2&rdquo;
            (migration 002_phase3). Until then every customer invoice counts at its total incl. VAT, as income with
            unknown VAT, and output VAT shows 0.
          </div>
        </div>
      ) : null}

      {report.revenueUnavailable ? (
        <div className="alert warn" role="status">
          {UI.alert}
          <div>
            <strong>Income not available.</strong> {report.revenueUnavailable}
          </div>
        </div>
      ) : null}

      {undatedCount ? (
        <div className="alert warn" role="status">
          {UI.alert}
          <div>
            <strong>{undatedRevenueText(report.basis, undatedCount)}.</strong>{' '}
            {undated.map((row) => `${plural(row.count, 'invoice')} in ${row.currency}, ${reportMoney(row.total, row.currency)} incl. VAT`).join('; ')}{' '}
            (all years).{' '}
            {report.basis === 'paid'
              ? 'Invoices marked paid before payment dates were recorded have no payment date, so they cannot be placed by payment date. Counting by invoice date still includes them.'
              : 'Add an invoice date to place them in a period.'}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** "Also USD 120,00, GBP 30,00" for the other currencies (never added in). */
function AlsoLine({ others, pick, suffix }: { others: PnlCurrency[]; pick: (line: PnlLine) => number; suffix?: (value: number) => string }) {
  const rest = others.filter((c) => pick(c.total) !== 0);
  if (!rest.length) return null;
  return (
    <span className="sub">
      Also{' '}
      {rest
        .map((c) => {
          const value = pick(c.total);
          // With a word after it ("loss"), the amount itself needs no minus sign.
          return suffix ? `${reportMoney(Math.abs(value), c.currency)} ${suffix(value)}` : signedMoney(value, c.currency);
        })
        .join(', ')}
    </span>
  );
}

function PnlCards({ report, main, others, role }: { report: PnlReport; main: PnlCurrency; others: PnlCurrency[]; role: Role }) {
  const t = main.total;
  const cur = main.currency;
  const isLoss = t.result < 0;
  const estimate = t.revenueVatUnknown > 0 || t.costsVatUnknown > 0;
  const costsBasis = t.costsVatUnknown > 0 ? 'excl. VAT where known' : 'excl. VAT';
  const reportQuery = `?period=year&year=${report.year}`;
  const goodsHref = `/reports/goods${reportQuery}`;
  const expensesHref = `/reports/expenses${reportQuery}`;

  return (
    <section className="kpis has-hero" aria-label={`Profit and loss ${report.year}`}>
      <div className="kpi hero">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.trend}</span>
          <span className="kpi-label">{isLoss ? 'Loss' : 'Profit'} in {report.year}</span>
        </div>
        <div className="kpi-value">
          <ReportBigMoney amount={t.result} currency={cur} signed />
        </div>
        <div className="kpi-hint">
          Income minus goods and expenses, {vatBasis(t)}
          {report.basis === 'paid' ? '. Income counted by payment date.' : '.'}
          <AlsoLine others={others} pick={(l) => l.result} suffix={(v) => (v < 0 ? 'loss' : 'profit')} />
        </div>
        <ul className="rpt-lines">
          <li>
            <span>{t.vatPosition < 0 ? 'VAT to get back (estimate)' : 'VAT to pay (estimate)'}</span>
            <b>{reportMoney(Math.abs(t.vatPosition), cur)}</b>
          </li>
        </ul>
        {estimate ? (
          <div className="kpi-foot">
            <span>
              Estimate: includes{' '}
              {[
                t.revenueVatUnknown > 0
                  ? `income from ${plural(t.revenueVatUnknownCount, 'invoice')} (${reportMoney(t.revenueVatUnknown, cur)})`
                  : '',
                t.costsVatUnknown > 0
                  ? `${plural(t.costsVatUnknownCount, 'cost record')} (${reportMoney(t.costsVatUnknown, cur)})`
                  : '',
              ]
                .filter(Boolean)
                .join(' and ')}{' '}
              with unknown VAT, at their total.
            </span>
          </div>
        ) : null}
      </div>

      <div className="kpi is-primary">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.coins}</span>
          <span className="kpi-label">Income</span>
        </div>
        <div className="kpi-value">
          <BigMoney amount={income(t)} currency={cur} />
        </div>
        <div className="kpi-hint">
          {plural(t.invoiceCount, 'customer invoice')}
          {t.revenueVatUnknown > 0 ? (
            <>
              , excl. VAT where known
              <span className="sub">
                Includes {reportMoney(t.revenueVatUnknown, cur)} from {plural(t.revenueVatUnknownCount, 'invoice')} with
                unknown VAT, at their total
              </span>
            </>
          ) : (
            ', excl. VAT'
          )}
          <AlsoLine others={others} pick={income} />
        </div>
      </div>

      <div className="kpi">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true"><NavIcon name="box" /></span>
          <span className="kpi-label">Goods</span>
        </div>
        <div className="kpi-value">
          <BigMoney amount={t.goods} currency={cur} />
        </div>
        <div className="kpi-hint">
          Stock from suppliers, {costsBasis}
          <AlsoLine others={others} pick={(l) => l.goods} />
        </div>
        {canOpen(role, goodsHref) ? (
          <div className="kpi-foot no-print">
            <span />
            <Link href={goodsHref}>Goods report</Link>
          </div>
        ) : null}
      </div>

      <div className="kpi">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true"><NavIcon name="receipt" /></span>
          <span className="kpi-label">Expenses</span>
        </div>
        <div className="kpi-value">
          <BigMoney amount={t.expenses} currency={cur} />
        </div>
        <div className="kpi-hint">
          Other costs, {costsBasis}
          <AlsoLine others={others} pick={(l) => l.expenses} />
        </div>
        {canOpen(role, expensesHref) ? (
          <div className="kpi-foot no-print">
            <span />
            <Link href={expensesHref}>Expenses report</Link>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function MonthChart({ report, months, currency, others }: { report: PnlReport; months: PnlCurrency[]; currency: string; others: string[] }) {
  const data = months.find((m) => m.currency === currency);
  const periods = data?.periods ?? [];
  const yearTotal = report.currencies.find((c) => c.currency === currency)?.total;
  const thisMonth = todayIso().slice(0, 7);
  const fmt = (v: number) => reportMoney(v, currency);
  const values = Object.fromEntries(periods.map((p) => [p.key, { income: income(p), goods: p.goods, expenses: p.expenses }]));

  return (
    <section className="panel" aria-labelledby="pnl-months-title">
      <div className="panel-head">
        <div>
          <h2 id="pnl-months-title">Month by month</h2>
          <p>
            {currency}, {report.year}, {yearTotal ? vatBasis(yearTotal) : 'excl. VAT'}. Income by {report.basis === 'paid' ? 'payment date' : 'invoice date'}, costs by
            invoice date.
          </p>
        </div>
      </div>
      <div className="rpt-grouped rpt-months-12">
        <ColumnChart
          label={`Income, goods and expenses per month in ${currency}, ${report.year}`}
          categories={periods.map((p) => ({ key: p.key, label: p.label.slice(0, 3), current: p.key === thisMonth }))}
          series={SERIES}
          values={values}
          format={fmt}
          stacked={false}
          height={190}
        />
      </div>
      {others.length ? (
        <p className="chart-note">
          Amounts in {others.join(', ')} are in the tables below
          {report.granularity === 'quarter' ? ', per quarter. Show per month to see them by month.' : '.'}
        </p>
      ) : null}
      <ChartTable>
        <table>
          <caption className="visually-hidden">Income, goods, expenses and result per month in {currency}</caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col" className="num">Income</th>
              <th scope="col" className="num">Goods</th>
              <th scope="col" className="num">Expenses</th>
              <th scope="col" className="num">Result</th>
            </tr>
          </thead>
          <tbody>
            {periods.map((p) => (
              <tr key={p.key}>
                <th scope="row">{p.label}</th>
                <td className="num money">{fmt(income(p))}</td>
                <td className="num money">{fmt(p.goods)}</td>
                <td className="num money">{fmt(p.expenses)}</td>
                <td className={`num money${p.result < 0 ? ' rpt-neg' : ''}`}>{signedMoney(p.result, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ChartTable>
    </section>
  );
}

function CostsAndVat({ data }: { data: PnlCurrency }) {
  const t = data.total;
  const cur = data.currency;
  return (
    <section className="panel" aria-labelledby="pnl-split-title">
      <div className="panel-head">
        <div>
          <h2 id="pnl-split-title">Costs and VAT</h2>
          <p>{cur}, {t.label.replace('Total ', '')}</p>
        </div>
      </div>
      <div className="rpt-split">
        <h3>Where the costs went</h3>
        {t.costs > 0 ? (
          <>
            <p className="muted rpt-split-total">
              Total {reportMoney(t.costs, cur)}, {t.costsVatUnknown > 0 ? 'excl. VAT where known' : 'excl. VAT'}
            </p>
            <SegmentedBar
              label={`Costs in ${cur}`}
              parts={[
                { key: 'goods', label: 'Goods', value: t.goods, color: 'var(--series-2)', darkText: true, display: reportMoney(t.goods, cur) },
                { key: 'expenses', label: 'Expenses', value: t.expenses, color: 'var(--series-3)', darkText: true, display: reportMoney(t.expenses, cur) },
              ]}
            />
          </>
        ) : (
          <p className="muted">No goods or expenses in this year.</p>
        )}
      </div>
      <div className="rpt-split">
        <h3>VAT (estimate, not a VAT return)</h3>
        <dl className="dl">
          <dt>VAT on your invoices</dt>
          <dd className="money">{reportMoney(t.outputVat, cur)}</dd>
          <dt>VAT on goods and expenses</dt>
          <dd className="money">{reportMoney(t.inputVat, cur)}</dd>
          <dt>{t.vatPosition < 0 ? 'To get back' : 'To pay'}</dt>
          <dd className="money">{reportMoney(Math.abs(t.vatPosition), cur)}</dd>
        </dl>
      </div>
    </section>
  );
}

function PnlTable({ data, granularity, single }: { data: PnlCurrency; granularity: PnlGranularity; single: boolean }) {
  const { currency, periods, total } = data;
  const per = granularity === 'month' ? 'By month' : 'By quarter';
  const hasUnknown = total.revenueVatUnknown > 0;

  return (
    <section className="panel flush" aria-labelledby={`pnl-${currency}`}>
      <div className="panel-head">
        <div>
          <h2 id={`pnl-${currency}`}>
            {per}
            {single ? '' : `, ${currency}`}
            {isCurrencyCode(currency) ? null : <span className="muted"> (unrecognised currency)</span>}
          </h2>
          <p>
            {currency}, {vatBasis(total)}. Result is income minus goods and expenses.
          </p>
          {total.revenueVatUnknown > 0 || total.costsVatUnknown > 0 ? (
            <p>
              Counted at their total because the VAT is unknown:{' '}
              {[
                total.revenueVatUnknown > 0
                  ? `${plural(total.revenueVatUnknownCount, 'customer invoice')} (${reportMoney(total.revenueVatUnknown, currency)})`
                  : '',
                total.costsVatUnknown > 0
                  ? `${plural(total.costsVatUnknownCount, 'cost record')} (${reportMoney(total.costsVatUnknown, currency)})`
                  : '',
              ]
                .filter(Boolean)
                .join(' and ')}
              .
            </p>
          ) : null}
        </div>
      </div>
      <div className="table-wrap cards rpt-grid">
        <table>
          <caption className="visually-hidden">
            Profit and loss {per.toLowerCase()} in {currency}
          </caption>
          <thead>
            <tr>
              <th scope="col">{granularity === 'month' ? 'Month' : 'Quarter'}</th>
              <th scope="col" className="num">Income</th>
              <th scope="col" className="num">Goods</th>
              <th scope="col" className="num">Expenses</th>
              <th scope="col" className="num">Result</th>
              <th scope="col" className="num">VAT balance</th>
            </tr>
          </thead>
          <tbody>
            {periods.map((p) => (
              <PnlRow key={p.key} line={p} currency={currency} showUnknown={hasUnknown} />
            ))}
            <PnlRow line={total} currency={currency} showUnknown={hasUnknown} isTotal />
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PnlRow({ line, currency, isTotal, showUnknown }: { line: PnlLine; currency: string; isTotal?: boolean; showUnknown: boolean }) {
  const neg = (n: number) => (n < 0 ? ' rpt-neg' : '');
  return (
    // Periods with nothing in them are left out of the phone cards; the desktop table keeps them.
    <tr className={isTotal ? 'rpt-total' : isEmptyLine(line) ? 'rpt-hide-phone' : undefined}>
      <th scope="row">{line.label}</th>
      <td data-label="Income" className="num">
        <span className="money">{reportMoney(income(line), currency)}</span>
        {showUnknown && line.revenueVatUnknown > 0 ? (
          <span className="sub nowrap">{reportMoney(line.revenueVatUnknown, currency)} VAT unknown</span>
        ) : null}
      </td>
      <td data-label="Goods" className="num money">
        {reportMoney(line.goods, currency)}
      </td>
      <td data-label="Expenses" className="num">
        <span className="money">{reportMoney(line.expenses, currency)}</span>
        {line.goods && line.expenses ? <span className="sub nowrap">Costs {reportMoney(line.costs, currency)}</span> : null}
      </td>
      <td data-label="Result" className={`num money strong${neg(line.result)}`}>
        {signedMoney(line.result, currency)}
      </td>
      <td data-label="VAT balance" className="num">
        <span className="money">{signedMoney(line.vatPosition, currency)}</span>
        {line.outputVat || line.inputVat ? (
          <span className="sub nowrap">
            Sales {reportMoney(line.outputVat, currency)}, costs {reportMoney(line.inputVat, currency)}
          </span>
        ) : null}
      </td>
    </tr>
  );
}

function Explanation({ report }: { report: PnlReport }) {
  return (
    <details className="panel rpt-explain">
      <summary>How this is calculated</summary>
      <ul>
        <li>
          Income: customer invoices, except those still being sent or failed,{' '}
          {report.basis === 'paid'
            ? 'only paid invoices, by payment date (Amsterdam time).'
            : 'by invoice date (else the day the invoice was sent, Amsterdam time).'}{' '}
          Excl. VAT where the VAT split is known. Other invoices count at their total incl. VAT and are marked as
          &ldquo;VAT unknown&rdquo;.
        </li>
        <li>
          Goods and expenses: bookable records only (no duplicates, records waiting for review or voided records), by
          invoice date, excl. VAT. Records without any VAT information count at their total.
        </li>
        <li>
          VAT balance: VAT on your customer invoices minus VAT on goods and expenses. A positive amount is VAT to pay, a
          negative amount is VAT you get back. This is an estimate, not a VAT return.
        </li>
        <li>Amounts in different currencies are never added together.</li>
      </ul>
    </details>
  );
}
