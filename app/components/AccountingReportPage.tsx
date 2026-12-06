// Goods / expense accounting report page (month, quarter or year). Server component.
//
// Totals count bookable records by default (?include=all adds duplicates and manual review; voided
// records never count). The BTW split per rate is computed on the server (lib/btw.ts); the browser
// and the PDF button only get slim rows without IBAN, notes or line items.

import Link from 'next/link';

import { ChartTable, BarList, ColumnChart, type Series } from './charts/Charts';
import { statusClass, statusLabel } from './invoices/ListPanels';
import { UI } from './NavIcon';
import { PanelRow, ReportBigMoney, ReportLoadError, plural } from './reports/parts';
import { Shell } from './Shell';
import { ReportPdfButton } from './ReportPdfButton';

import { parseIncludeMode, type IncludeMode } from '@/lib/accounting/bookable';
import { accountingKind } from '@/lib/accounting/kinds';
import { reportPageUser } from '@/lib/accounting/page-access';
import { compareCurrencies, reportMoney, type BtwCurrencySummary } from '@/lib/btw';
import { publicErrorMessage } from '@/lib/errors';
import { DEFAULT_CURRENCY, shortDate, todayIso, toNumber } from '@/lib/format';
import { canOpen } from '@/lib/nav';
import { can, type Permission } from '@/lib/permissions';
import {
  MONTH_NAMES,
  periodKey,
  periodLabel,
  resolveReportSelection,
  type ReportSelection,
} from '@/lib/report-range';
import {
  EXCLUDED_REASON_LABELS,
  getAccountingReport,
  getAvailableReportYears,
  getLatestReportDate,
  type AccountingReport,
  type MonthlyBreakdown,
  type ReportKind,
  type ReportRow,
  type ReportSummary,
} from '@/lib/reports';

type SearchParams = Record<string, string | string[] | undefined>;

function getString(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/** Panel shown instead of a page when the user's role lacks the permission. */
export function NoPermissionPanel({ permission }: { permission: Permission }) {
  return (
    <div className="panel error-panel" role="alert">
      <div className="panel-head">
        <h2>No permission</h2>
        <span className="pill">{permission}</span>
      </div>
      <p>Your role cannot open this page. Ask an admin if you need access.</p>
    </div>
  );
}

export function includeNote(include: IncludeMode) {
  return include === 'all'
    ? 'all records except voided ones, including duplicates and records waiting for manual review.'
    : 'bookable records only. Duplicates, records waiting for manual review and voided records are not counted.';
}

function reportHref(selection: ReportSelection, include: IncludeMode, path: string) {
  const params = new URLSearchParams({
    period: selection.period,
    year: String(selection.year),
    month: String(selection.month),
    quarter: String(selection.quarter),
  });
  if (include === 'all') params.set('include', 'all');
  return `${path}?${params.toString()}`;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The currency the chart and the supplier ranking use: EUR when present, else the one with the most invoices. */
function mainCurrency(summary: ReportSummary[]): string {
  if (!summary.length) return DEFAULT_CURRENCY;
  if (summary.some((row) => row.currency === DEFAULT_CURRENCY)) return DEFAULT_CURRENCY;
  return [...summary].sort((a, b) => Number(b.invoice_count) - Number(a.invoice_count) || compareCurrencies(a.currency, b.currency))[0].currency;
}

export async function AccountingReportPage({ kind, searchParams }: { kind: ReportKind; searchParams: SearchParams }) {
  const cfg = accountingKind(kind);
  const isGoods = kind === 'goods';
  const title = isGoods ? 'Goods report' : 'Expenses report';
  const reportName = isGoods ? 'Goods Invoices Report' : 'Expense Invoices Report';
  const path = isGoods ? '/reports/goods' : '/reports/expenses';
  const subtitle = `${isGoods ? 'Goods invoices' : 'Expenses'} for a month, quarter or year, with VAT per rate.`;

  // No session (signed out, disabled, signed out everywhere): to /login, not an error or a
  // "no permission" panel. redirect() throws, so this stays outside any try/catch.
  const user = await reportPageUser(path);
  if (!can(user.role, 'reports.view')) {
    return (
      <Shell title={title} subtitle={subtitle}>
        <NoPermissionPanel permission="reports.view" />
      </Shell>
    );
  }

  const include = parseIncludeMode(getString(searchParams.include));

  let selection: ReportSelection | null = null;
  let years: number[] = [];
  let report: AccountingReport | null = null;
  let error: string | null = null;

  try {
    const [latestDate, availableYears] = await Promise.all([
      getLatestReportDate(kind),
      getAvailableReportYears(kind),
    ]);
    selection = resolveReportSelection(searchParams, latestDate);
    years = availableYears.includes(selection.year) ? availableYears : [selection.year, ...availableYears].sort((a, b) => b - a);
    report = await getAccountingReport(kind, selection, include);
  } catch (e) {
    error = publicErrorMessage(e, 'Could not load the report', `page ${path}`);
  }

  if (!selection || !report) {
    return (
      <Shell title={title} subtitle={subtitle}>
        <ReportLoadError title="The report could not be loaded" message={error} />
      </Shell>
    );
  }

  const label = periodLabel(selection);
  const fileName = `PlusTensions_${isGoods ? 'Goods' : 'Expense'}_Report_${periodKey(selection)}${include === 'all' ? '_all' : ''}`;
  const { transactions, summary, monthlyBreakdown, excluded, undated, btw } = report;
  const totalInvoices = summary.reduce((total, row) => total + Number(row.invoice_count || 0), 0);
  const undatedCount = undated.reduce((total, row) => total + Number(row.count || 0), 0);
  const excludedCount = excluded.reduce((total, row) => total + Number(row.count || 0), 0);
  const otherInclude: IncludeMode = include === 'all' ? 'bookable' : 'all';
  const currency = mainCurrency(summary);
  const noun = isGoods ? 'goods invoice' : 'expense';
  const listHref = canOpen(user.role, cfg.listPath) ? cfg.listPath : null;
  const showMonths = selection.period !== 'month' && monthlyBreakdown.length > 0;
  const btwPanel = btw.length ? <BtwPanel key="btw" btw={btw} label={label} /> : null;
  const excludedPanel = excludedCount > 0 ? <ExcludedPanel key="excluded" excluded={excluded} count={excludedCount} /> : null;

  return (
    <Shell
      title={title}
      subtitle={subtitle}
      actions={
        transactions.length > 0 ? (
          <ReportPdfButton
            reportTitle={reportName}
            periodLabel={label}
            fileName={fileName}
            includeNote={includeNote(include)}
            transactions={transactions}
            summary={summary}
            monthlyBreakdown={monthlyBreakdown}
            btw={btw}
            excluded={excluded}
            undated={undated}
          />
        ) : null
      }
    >
      <div className="pt-reports">
        <form method="get" className="rpt-toolbar no-print" aria-label="Report period">
          <label className="rpt-field">
            Report for
            <select name="period" defaultValue={selection.period}>
              <option value="month">One month</option>
              <option value="quarter">One quarter</option>
              <option value="year">A whole year</option>
            </select>
          </label>
          <label className="rpt-field">
            Year
            <select name="year" defaultValue={String(selection.year)}>
              {years.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <label className="rpt-field" title="Used when the report is for one month">
            Month
            <select name="month" defaultValue={String(selection.month)}>
              {MONTH_NAMES.map((name, index) => (
                <option key={name} value={index + 1}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="rpt-field" title="Used when the report is for one quarter">
            Quarter
            <select name="quarter" defaultValue={String(selection.quarter)}>
              {[1, 2, 3, 4].map((q) => (
                <option key={q} value={q}>
                  Q{q}
                </option>
              ))}
            </select>
          </label>
          <label className="rpt-field rpt-wide">
            Records
            <select name="include" defaultValue={include === 'all' ? 'all' : ''}>
              <option value="">Bookable only</option>
              <option value="all">All, with duplicates and review</option>
            </select>
          </label>
          <button className="btn" type="submit">
            Show report
          </button>
        </form>

        <div className="rpt-head">
          <div>
            <h2>
              {isGoods ? 'Goods invoices' : 'Expenses'}, {label}
            </h2>
            <p>
              {plural(totalInvoices, noun)}. {capitalize(includeNote(include))}{' '}
              <Link className="no-print" href={reportHref(selection, otherInclude, path)}>
                {otherInclude === 'all' ? 'Show all records' : 'Show bookable records only'}
              </Link>
            </p>
          </div>
        </div>

        {undatedCount > 0 ? (
          <div className="alert warn" role="status">
            {UI.alert}
            <div style={{ flex: 1 }}>
              <strong>
                {undatedCount} {undatedCount === 1 ? 'record has' : 'records have'} no invoice date.
              </strong>{' '}
              No report can count {undatedCount === 1 ? 'it' : 'them'} until the date is added (
              {undated.map((row) => `${plural(Number(row.count), 'record')} in ${row.currency}, ${reportMoney(row.total, row.currency)}`).join('; ')}
              ). Duplicates and records waiting for review are included here, like in the list.
            </div>
            <Link className="btn ghost small no-print" href={`${cfg.listPath}?undated=1`}>
              Add the dates
            </Link>
          </div>
        ) : null}

        {summary.length ? (
          <SummaryCards summary={summary} noun={noun} />
        ) : (
          <div className="empty" style={{ marginBottom: 18 }}>
            <strong>No {isGoods ? 'goods invoices' : 'expenses'} in {label}</strong>
            Choose another period above
            {include === 'bookable' && excludedCount ? ', or include the records that are not bookable' : ''}.
            <div className="btn-row no-print">
              {include === 'bookable' && excludedCount ? (
                <Link className="btn ghost small" href={reportHref(selection, 'all', path)}>
                  Show all records
                </Link>
              ) : null}
              {listHref ? (
                <Link className="btn ghost small" href={listHref}>
                  Open {isGoods ? 'goods invoices' : 'expenses'}
                </Link>
              ) : null}
            </div>
          </div>
        )}

        {/* Two panels per row: the chart (quarter and year) or the VAT table (month) next to the ranking. */}
        <PanelRow>
          {[
            showMonths ? (
              <MonthlyPanel key="months" selection={selection} breakdown={monthlyBreakdown} currency={currency} noun={noun} />
            ) : (
              btwPanel
            ),
            summary.length ? <SuppliersPanel key="suppliers" transactions={transactions} currency={currency} isGoods={isGoods} noun={noun} /> : null,
          ]}
        </PanelRow>

        <PanelRow>{[showMonths ? btwPanel : null, excludedPanel]}</PanelRow>

        {transactions.length ? <TransactionsPanel transactions={transactions} detailPath={cfg.detailPath} label={label} noun={noun} /> : null}
      </div>
    </Shell>
  );
}

function SummaryCards({ summary, noun }: { summary: ReportSummary[]; noun: string }) {
  const rows = [...summary].sort((a, b) => compareCurrencies(a.currency, b.currency));
  // Every line shows, also at zero: a VAT, shipping or discount of 0 is a fact worth seeing.
  const line = (name: string, value: string, currency: string) => (
    <li key={name}>
      <span>{name}</span>
      <b>{reportMoney(value, currency)}</b>
    </li>
  );
  return (
    <section className="kpis rpt-cards" aria-label="Report totals">
      {rows.map((row, index) => (
        <div className={index === 0 ? 'kpi is-primary' : 'kpi'} key={row.currency}>
          <div className="kpi-top">
            <span className="kpi-icon" aria-hidden="true">{UI.coins}</span>
            <span className="kpi-label">Total in {row.currency}</span>
          </div>
          <div className="kpi-value">
            <ReportBigMoney amount={toNumber(row.total) ?? 0} currency={row.currency} />
          </div>
          <div className="kpi-hint">{plural(Number(row.invoice_count), noun)}, incl. VAT</div>
          <ul className="rpt-lines">
            {line('Subtotal', row.subtotal, row.currency)}
            {line('VAT', row.vat, row.currency)}
            {line('Shipping', row.shipping, row.currency)}
            {line('Discount', row.discount, row.currency)}
          </ul>
        </div>
      ))}
    </section>
  );
}

const MONTH_SERIES: Series[] = [{ key: 'total', label: 'Total', color: 'var(--series-1)' }];

function monthKeys(selection: ReportSelection): string[] {
  const first = selection.period === 'quarter' ? selection.quarter * 3 - 2 : 1;
  const count = selection.period === 'quarter' ? 3 : 12;
  return Array.from({ length: count }, (_, i) => `${selection.year}-${String(first + i).padStart(2, '0')}`);
}

function MonthlyPanel({ selection, breakdown, currency, noun }: { selection: ReportSelection; breakdown: MonthlyBreakdown[]; currency: string; noun: string }) {
  const keys = monthKeys(selection);
  const thisMonth = todayIso().slice(0, 7);
  const monthName = (key: string) => MONTH_NAMES[Number(key.slice(5, 7)) - 1];
  const values = Object.fromEntries(
    keys.map((key) => [key, { total: toNumber(breakdown.find((r) => r.month === key && r.currency === currency)?.total) ?? 0 }]),
  );
  const others = [...new Set(breakdown.filter((r) => r.currency !== currency).map((r) => r.currency))];

  return (
    <section className="panel" aria-labelledby="report-months">
      <div className="panel-head">
        <div>
          <h2 id="report-months">Month by month</h2>
          <p>{currency}, total incl. VAT per month.</p>
        </div>
      </div>
      <div className={keys.length > 6 ? 'rpt-months-12' : undefined}>
        <ColumnChart
          label={`Total per month in ${currency}`}
          categories={keys.map((key) => ({ key, label: monthName(key).slice(0, 3), current: key === thisMonth }))}
          series={MONTH_SERIES}
          values={values}
          format={(v) => reportMoney(v, currency)}
          caps
          height={180}
        />
      </div>
      {others.length ? <p className="chart-note">Amounts in {others.join(', ')} are in the table.</p> : null}
      <ChartTable>
        <table>
          <caption className="visually-hidden">Monthly breakdown per currency</caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col" className="num">{capitalize(noun)}s</th>
              <th scope="col" className="num">Subtotal</th>
              <th scope="col" className="num">VAT</th>
              <th scope="col" className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {breakdown.map((row) => (
              <tr key={`${row.month}-${row.currency}`}>
                <th scope="row">
                  {monthName(row.month)}
                  {row.currency !== currency ? <span className="sub">{row.currency}</span> : null}
                </th>
                <td className="num">{row.invoice_count}</td>
                <td className="num money">{reportMoney(row.subtotal, row.currency)}</td>
                <td className="num money">{reportMoney(row.vat, row.currency)}</td>
                <td className="num money">{reportMoney(row.total, row.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ChartTable>
    </section>
  );
}

type SupplierTotal = { key: string; name: string; currency: string; count: number; total: number };

function supplierTotals(transactions: ReportRow[]): SupplierTotal[] {
  const map = new Map<string, SupplierTotal>();
  for (const row of transactions) {
    const name = row.company_name?.trim() || 'Unknown supplier';
    const key = `${row.currency}|${name.toLowerCase()}`;
    const item = map.get(key) ?? { key, name, currency: row.currency, count: 0, total: 0 };
    item.count += 1;
    item.total += toNumber(row.total_amount) ?? 0;
    map.set(key, item);
  }
  return [...map.values()]
    .map((item) => ({ ...item, total: Math.round(item.total * 100) / 100 }))
    .sort((a, b) => compareCurrencies(a.currency, b.currency) || b.total - a.total);
}

function SuppliersPanel({ transactions, currency, isGoods, noun }: { transactions: ReportRow[]; currency: string; isGoods: boolean; noun: string }) {
  const all = supplierTotals(transactions);
  const top = all.filter((s) => s.currency === currency).slice(0, 6);
  const others = [...new Set(all.filter((s) => s.currency !== currency).map((s) => s.currency))];
  const fmt = (v: number) => reportMoney(v, currency);
  const heading = isGoods ? 'Biggest suppliers' : 'Biggest costs by supplier';

  return (
    <section className="panel" aria-labelledby="report-suppliers">
      <div className="panel-head">
        <div>
          <h2 id="report-suppliers">{heading}</h2>
          <p>{currency}, total incl. VAT in this report.</p>
        </div>
      </div>
      {top.length ? (
        <BarList
          label={`${heading} in ${currency}`}
          format={fmt}
          items={top.map((s) => ({
            key: s.key,
            label: s.name,
            value: fmt(s.total),
            note: plural(s.count, noun),
            parts: [{ key: 'total', label: 'Total', value: s.total, color: 'var(--series-1)' }],
          }))}
        />
      ) : (
        <p className="muted">No {noun}s in {currency} in this report.</p>
      )}
      {others.length ? <p className="chart-note">Suppliers paid in {others.join(', ')} are in the table.</p> : null}
      <ChartTable>
        <table>
          <caption className="visually-hidden">{heading}, every currency</caption>
          <thead>
            <tr>
              <th scope="col">Supplier</th>
              <th scope="col" className="num">{capitalize(noun)}s</th>
              <th scope="col" className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {all.map((s) => (
              <tr key={s.key}>
                <th scope="row">{s.name}</th>
                <td className="num">{s.count}</td>
                <td className="num money">{reportMoney(s.total, s.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ChartTable>
    </section>
  );
}

function ExcludedPanel({ excluded, count }: { excluded: AccountingReport['excluded']; count: number }) {
  return (
    <section className="panel flush" aria-labelledby="report-excluded">
      <div className="panel-head">
        <div>
          <h2 id="report-excluded">Not counted</h2>
          <p>{plural(count, 'record')} in this period are left out of the totals.</p>
        </div>
      </div>
      <div className="table-wrap cards rpt-grid">
        <table>
          <caption className="visually-hidden">Records not counted in the totals</caption>
          <thead>
            <tr>
              <th scope="col">Reason</th>
              <th scope="col" className="num">Records</th>
              <th scope="col" className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {excluded.map((row) => (
              <tr key={`${row.reason}-${row.currency}`}>
                <th scope="row">{row.reason === 'manual_review' ? 'Needs review' : EXCLUDED_REASON_LABELS[row.reason] || row.reason}</th>
                <td data-label="Records" className="num">{row.count}</td>
                <td data-label="Total" className="num money">{reportMoney(row.total, row.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function BtwPanel({ btw, label }: { btw: BtwCurrencySummary[]; label: string }) {
  const unknown = btw.reduce((total, cur) => total + cur.sources.unknown, 0);
  const fromLines = btw.reduce((total, cur) => total + cur.sources.lines, 0);
  const several = btw.length > 1;

  return (
    <section className="panel flush" aria-labelledby="report-btw">
      <div className="panel-head">
        <div>
          <h2 id="report-btw">VAT per rate</h2>
          <p>{label}. The base is the amount excl. VAT.</p>
        </div>
      </div>
      <div className="table-wrap cards rpt-grid">
        <table>
          <caption className="visually-hidden">VAT (BTW) per rate and currency</caption>
          <thead>
            <tr>
              <th scope="col">Rate</th>
              <th scope="col" className="num">Records</th>
              <th scope="col" className="num">Base</th>
              <th scope="col" className="num">VAT</th>
            </tr>
          </thead>
          <tbody>
            {btw.map((cur) => (
              <BtwRows key={cur.currency} summary={cur} several={several} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="rpt-note" style={{ padding: '0 20px 16px' }}>
        Invoices with more than one rate are split by their lines ({fromLines} this time).
        {unknown > 0
          ? ` ${unknown} ${unknown === 1 ? 'record has' : 'records have'} no usable VAT rate and ${unknown === 1 ? 'is' : 'are'} listed under “Unknown rate”.`
          : ''}
      </p>
    </section>
  );
}

function BtwRows({ summary, several }: { summary: BtwCurrencySummary; several: boolean }) {
  const { currency } = summary;
  return (
    <>
      {summary.rows.map((row) => (
        <tr key={`${currency}-${row.rate}`}>
          <th scope="row">
            {row.label}
            {several ? <span className="sub">{currency}</span> : null}
          </th>
          <td data-label="Records" className="num rpt-hide-phone">
            {row.count}
          </td>
          <td data-label="Base" className="num money">
            {reportMoney(row.base, currency)}
          </td>
          <td data-label="VAT" className="num money">
            {reportMoney(row.vat, currency)}
          </td>
        </tr>
      ))}
      <tr className="rpt-total">
        <th scope="row">Total {currency}</th>
        <td data-label="Records" className="num rpt-hide-phone" />
        <td data-label="Base" className="num money">
          {reportMoney(summary.totalBase, currency)}
        </td>
        <td data-label="VAT" className="num money">
          {reportMoney(summary.totalVat, currency)}
        </td>
      </tr>
      {summary.difference !== 0 ? (
        <tr className="rpt-diff">
          <th scope="row">Difference to the period VAT total ({reportMoney(summary.periodVat, currency)})</th>
          <td className="num rpt-hide-phone" />
          <td className="num rpt-hide-phone" />
          <td data-label="Difference" className="num money">
            {reportMoney(summary.difference, currency)}
          </td>
        </tr>
      ) : null}
    </>
  );
}

function TransactionsPanel({
  transactions,
  detailPath,
  label,
  noun,
}: {
  transactions: ReportRow[];
  detailPath: (id: string) => string;
  label: string;
  noun: string;
}) {
  return (
    <section className="panel flush" aria-labelledby="report-transactions">
      <div className="panel-head">
        <div>
          <h2 id="report-transactions">{capitalize(noun)}s in this report</h2>
          <p>
            {plural(transactions.length, noun)} in {label}, oldest first.
          </p>
        </div>
      </div>
      <div className="table-wrap cards rpt-grid">
        <table>
          <caption className="visually-hidden">{capitalize(noun)}s counted in this report</caption>
          <thead>
            <tr>
              <th scope="col">Supplier</th>
              <th scope="col">Date</th>
              <th scope="col">VAT number</th>
              <th scope="col" className="num">Subtotal</th>
              <th scope="col" className="num">VAT</th>
              <th scope="col" className="num">Total</th>
              <th scope="col">Status</th>
              <th scope="col" className="num no-print">
                <span className="visually-hidden">File</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {transactions.map((row) => {
              const flaggedDuplicate = row.is_duplicate && row.status !== 'duplicate';
              return (
                <tr key={row.id}>
                  <th scope="row" className="cell-clip" style={{ fontWeight: 'inherit' }}>
                    <Link className="main-cell" href={detailPath(row.id)}>
                      {row.company_name || 'Unknown supplier'}
                    </Link>
                    <span className="sub mono">{row.invoice_number || 'No invoice number'}</span>
                  </th>
                  <td data-label="Date" className="nowrap">
                    {shortDate(row.invoice_date)}
                  </td>
                  <td data-label="VAT number" className="mono muted rpt-hide-phone">
                    {row.vat_number || '—'}
                  </td>
                  <td data-label="Subtotal" className="num money muted rpt-hide-phone">
                    {reportMoney(row.subtotal_excl_vat, row.currency)}
                  </td>
                  <td data-label="VAT" className="num money muted rpt-hide-phone">
                    {reportMoney(row.vat_amount, row.currency)}
                  </td>
                  <td data-label="Total" className="num money">
                    {reportMoney(row.total_amount, row.currency)}
                  </td>
                  <td data-label="Status">
                    <span className="btn-row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                      <span className={statusClass(row.status)}>{statusLabel(row.status)}</span>
                      {flaggedDuplicate ? <span className="badge duplicate">Duplicate</span> : null}
                    </span>
                  </td>
                  <td data-label="" className="num no-print">
                    {row.google_drive_url ? (
                      <a
                        className="nowrap"
                        href={row.google_drive_url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Open file of invoice ${row.invoice_number || row.id}`}
                      >
                        Open file
                      </a>
                    ) : (
                      <span className="muted">No file</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
