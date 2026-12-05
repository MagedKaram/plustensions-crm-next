// Goods / expense accounting report page (month, quarter or year). Server component.
//
// Totals count bookable records by default (?include=all adds duplicates and manual review; voided
// records never count). The BTW split per rate is computed on the server (lib/btw.ts); the browser
// and the PDF button only get slim rows without IBAN, notes or line items.

import Link from 'next/link';

import { Shell } from './Shell';
import { ReportPdfButton } from './ReportPdfButton';

import { parseIncludeMode, type IncludeMode } from '@/lib/accounting/bookable';
import { accountingKind } from '@/lib/accounting/kinds';
import { reportPageUser } from '@/lib/accounting/page-access';
import { reportMoney, type BtwCurrencySummary } from '@/lib/btw';
import { publicErrorMessage } from '@/lib/errors';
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
  type ReportKind,
} from '@/lib/reports';

type SearchParams = Record<string, string | string[] | undefined>;

function getString(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

// Layout that globals.css has no class for (scoped to this page by the report- prefix).
const REPORT_CSS = `
.report-controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; }
.report-controls .report-field { display: flex; flex-direction: column; gap: 6px; margin: 0; }
.report-controls .report-field select { width: auto; min-width: 140px; }
.report-meta { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin-top: 12px; font-size: 12.5px; }
.report-warn { border-color: #fde68a; background: #fffbeb; }
.report-warn h2 { color: var(--warn); }
.report-notice { font-size: 13px; }
.report-notice ul { margin: 8px 0 0; padding-left: 18px; }
.report-diff td { color: var(--warn); font-weight: 600; }
.report-total td, .report-total th { font-weight: 700; }
.report-currency-head th { background: var(--surface-2); }
@media (max-width: 640px) {
  .report-controls .report-field, .report-controls .report-field select, .report-controls .btn { width: 100%; }
}
`;

export function ReportStyles() {
  return <style>{REPORT_CSS}</style>;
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

function badgeClass(status: string, isDuplicate: boolean) {
  return isDuplicate ? 'badge duplicate' : `badge ${status}`;
}

export async function AccountingReportPage({ kind, searchParams }: { kind: ReportKind; searchParams: SearchParams }) {
  const cfg = accountingKind(kind);
  const isGoods = kind === 'goods';
  const title = isGoods ? 'Goods Reports' : 'Expense Reports';
  const reportName = isGoods ? 'Goods Invoices Report' : 'Expense Invoices Report';
  const path = isGoods ? '/reports/goods' : '/reports/expenses';
  const subtitle = `Monthly, quarterly or yearly ${isGoods ? 'goods' : 'expense'} accounting reports with VAT per rate.`;

  // No session (signed out, disabled, signed out everywhere): to /login, not an error or a
  // "no permission" panel. redirect() throws, so this stays outside any try/catch.
  const user = await reportPageUser(path);
  if (!can(user.role, 'reports.view')) {
    return (
      <Shell title={title} crumb="Reports" subtitle={subtitle}>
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
      <Shell title={title} crumb="Reports" subtitle={subtitle}>
        <div className="panel error-panel">
          <div className="panel-head">
            <h2>The report could not be loaded</h2>
            <span className="pill">Database</span>
          </div>
          <div className="msg" role="alert">
            {error}
          </div>
        </div>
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

  return (
    <Shell
      title={title}
      crumb="Reports"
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
      <ReportStyles />

      {/* CONTROLS */}
      <section className="panel no-print" aria-label="Report period">
        <form method="get" className="report-controls">
          <label className="report-field">
            Report type
            <select name="period" defaultValue={selection.period}>
              <option value="month">Monthly report</option>
              <option value="quarter">Quarterly report</option>
              <option value="year">Yearly report</option>
            </select>
          </label>

          <label className="report-field">
            Year
            <select name="year" defaultValue={String(selection.year)}>
              {years.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>

          <label className="report-field">
            Month (monthly report)
            <select name="month" defaultValue={String(selection.month)}>
              {MONTH_NAMES.map((name, index) => (
                <option key={name} value={index + 1}>
                  {String(index + 1).padStart(2, '0')} - {name}
                </option>
              ))}
            </select>
          </label>

          <label className="report-field">
            Quarter (quarterly report)
            <select name="quarter" defaultValue={String(selection.quarter)}>
              {[1, 2, 3, 4].map((q) => (
                <option key={q} value={q}>
                  Q{q}
                </option>
              ))}
            </select>
          </label>

          <label className="report-field">
            Records
            <select name="include" defaultValue={include === 'all' ? 'all' : ''}>
              <option value="">Bookable only</option>
              <option value="all">All (incl. duplicates and manual review)</option>
            </select>
          </label>

          <button className="btn" type="submit">
            Generate report
          </button>
        </form>
      </section>

      {/* REPORT TITLE */}
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>{reportName}</h2>
            <p className="muted">{label}</p>
          </div>
          <span className="pill">
            {totalInvoices} {totalInvoices === 1 ? 'invoice' : 'invoices'}
          </span>
        </div>
        <p className="report-notice">
          <strong>Included:</strong> {includeNote(include)}{' '}
          <Link href={reportHref(selection, otherInclude, path)}>
            {otherInclude === 'all' ? 'Show all records' : 'Show bookable records only'}
          </Link>
        </p>
      </section>

      {/* NEEDS A DATE */}
      {undatedCount > 0 ? (
        <section className="panel report-warn" role="status">
          <div className="panel-head">
            <h2>
              {undatedCount} {undatedCount === 1 ? 'record has' : 'records have'} no invoice date
            </h2>
            <Link className="btn ghost small" href={`${cfg.listPath}?undated=1`}>
              Open the list
            </Link>
          </div>
          <p className="report-notice">
            Non-voided records, duplicates and manual review included (the same records the list shows). They
            cannot be placed in any period, so no report counts them:{' '}
            {undated.map((row) => `${row.count} × ${reportMoney(row.total, row.currency)}`).join(' · ')}. Add the invoice date
            to include them.
          </p>
        </section>
      ) : null}

      {/* SUMMARY CARDS */}
      {summary.length ? (
        <div className="kpis">
          {summary.map((row) => (
            <div className="kpi is-primary" key={row.currency}>
              <div className="kpi-label">
                {row.currency} · {row.invoice_count} invoices
              </div>
              <div className="kpi-value">{reportMoney(row.total, row.currency)}</div>
              <div className="kpi-hint">
                Subtotal {reportMoney(row.subtotal, row.currency)}
                <br />
                VAT {reportMoney(row.vat, row.currency)}
                <br />
                Shipping {reportMoney(row.shipping, row.currency)} · Discount {reportMoney(row.discount, row.currency)}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty panel">
          <strong>No invoices found for this period.</strong>
          Choose another period{include === 'bookable' ? ' or include all records' : ''}.
        </div>
      )}

      {/* NOT INCLUDED */}
      {excludedCount > 0 ? (
        <section className="panel" aria-labelledby="report-excluded">
          <div className="panel-head">
            <h2 id="report-excluded">Not included in these totals</h2>
            <span className="pill">{excludedCount} records</span>
          </div>
          <div className="table-wrap cards">
            <table>
              <thead>
                <tr>
                  <th scope="col">Reason</th>
                  <th scope="col">Currency</th>
                  <th scope="col" className="num">
                    Records
                  </th>
                  <th scope="col" className="num">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {excluded.map((row) => (
                  <tr key={`${row.reason}-${row.currency}`}>
                    <td data-label="Reason">{EXCLUDED_REASON_LABELS[row.reason] || row.reason}</td>
                    <td data-label="Currency">{row.currency}</td>
                    <td data-label="Records" className="num">
                      {row.count}
                    </td>
                    <td data-label="Total" className="money num">
                      {reportMoney(row.total, row.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* BTW PER RATE */}
      {btw.length ? <BtwPanel btw={btw} label={label} /> : null}

      {/* MONTHLY BREAKDOWN */}
      {selection.period !== 'month' && monthlyBreakdown.length > 0 ? (
        <section className="panel" aria-labelledby="report-breakdown">
          <div className="panel-head">
            <h2 id="report-breakdown">Monthly breakdown</h2>
            <span className="pill">{label}</span>
          </div>
          <div className="table-wrap cards">
            <table>
              <thead>
                <tr>
                  <th scope="col">Month</th>
                  <th scope="col">Currency</th>
                  <th scope="col" className="num">
                    Invoices
                  </th>
                  <th scope="col" className="num">
                    Subtotal
                  </th>
                  <th scope="col" className="num">
                    VAT
                  </th>
                  <th scope="col" className="num">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {monthlyBreakdown.map((row) => (
                  <tr key={`${row.month}-${row.currency}`}>
                    <th scope="row" className="mono">
                      {row.month}
                    </th>
                    <td data-label="Currency">{row.currency}</td>
                    <td data-label="Invoices" className="num">
                      {row.invoice_count}
                    </td>
                    <td data-label="Subtotal" className="money num">
                      {reportMoney(row.subtotal, row.currency)}
                    </td>
                    <td data-label="VAT" className="money num">
                      {reportMoney(row.vat, row.currency)}
                    </td>
                    <td data-label="Total" className="money num strong">
                      {reportMoney(row.total, row.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* TRANSACTIONS */}
      <section className="panel" aria-labelledby="report-transactions">
        <div className="panel-head">
          <div>
            <h2 id="report-transactions">Transactions</h2>
            <p className="muted">All invoices counted in this report</p>
          </div>
          <span className="pill">{transactions.length} transactions</span>
        </div>

        {transactions.length ? (
          <div className="table-wrap cards">
            <table>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Company</th>
                  <th scope="col">Invoice #</th>
                  <th scope="col">VAT #</th>
                  <th scope="col">Currency</th>
                  <th scope="col" className="num">
                    Subtotal
                  </th>
                  <th scope="col" className="num">
                    VAT
                  </th>
                  <th scope="col" className="num">
                    Total
                  </th>
                  <th scope="col">Status</th>
                  <th scope="col">File</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((row) => {
                  const status = row.status || 'unknown';
                  return (
                    <tr key={row.id}>
                      <td data-label="Date" className="mono">
                        {row.invoice_date}
                      </td>
                      <td data-label="Company" className="strong">
                        <Link href={cfg.detailPath(row.id)}>{row.company_name || 'Unknown'}</Link>
                      </td>
                      <td data-label="Invoice #" className="mono">
                        {row.invoice_number || '—'}
                      </td>
                      <td data-label="VAT #" className="mono muted">
                        {row.vat_number || '—'}
                      </td>
                      <td data-label="Currency">{row.currency}</td>
                      <td data-label="Subtotal" className="money num muted">
                        {reportMoney(row.subtotal_excl_vat, row.currency)}
                      </td>
                      <td data-label="VAT" className="money num muted">
                        {reportMoney(row.vat_amount, row.currency)}
                      </td>
                      <td data-label="Total" className="money num">
                        {reportMoney(row.total_amount, row.currency)}
                      </td>
                      <td data-label="Status">
                        <span className={badgeClass(status, row.is_duplicate)}>
                          {row.is_duplicate && status !== 'duplicate' ? `${status} · duplicate` : status}
                        </span>
                      </td>
                      <td data-label="File">
                        {row.google_drive_url ? (
                          <a
                            href={row.google_drive_url}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open file of invoice ${row.invoice_number || row.id}`}
                          >
                            Open
                          </a>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <strong>No transactions found.</strong>
            Nothing is counted for {label}.
          </div>
        )}
      </section>
    </Shell>
  );
}

function BtwPanel({ btw, label }: { btw: BtwCurrencySummary[]; label: string }) {
  const unknown = btw.reduce((total, cur) => total + cur.sources.unknown, 0);
  const fromLines = btw.reduce((total, cur) => total + cur.sources.lines, 0);

  return (
    <section className="panel" aria-labelledby="report-btw">
      <div className="panel-head">
        <h2 id="report-btw">VAT (BTW) per rate</h2>
        <span className="pill">{label}</span>
      </div>

      <div className="table-wrap cards">
        <table>
          <thead>
            <tr>
              <th scope="col">Rate</th>
              <th scope="col">Currency</th>
              <th scope="col" className="num">
                Records
              </th>
              <th scope="col" className="num">
                Base (excl. VAT)
              </th>
              <th scope="col" className="num">
                VAT
              </th>
            </tr>
          </thead>
          <tbody>
            {btw.map((cur) => (
              <BtwRows key={cur.currency} summary={cur} />
            ))}
          </tbody>
        </table>
      </div>

      <p className="muted report-meta">
        <span>Mixed-rate invoices are split by their line items ({fromLines} split this way).</span>
        {unknown > 0 ? (
          <span>
            {unknown} {unknown === 1 ? 'record has' : 'records have'} no usable VAT rate and {unknown === 1 ? 'is' : 'are'}{' '}
            listed under &ldquo;Unknown rate&rdquo;.
          </span>
        ) : null}
      </p>
    </section>
  );
}

function BtwRows({ summary }: { summary: BtwCurrencySummary }) {
  const { currency } = summary;
  return (
    <>
      {summary.rows.map((row) => (
        <tr key={`${currency}-${row.rate}`}>
          <th scope="row">{row.label}</th>
          <td data-label="Currency">{currency}</td>
          <td data-label="Records" className="num">
            {row.count}
          </td>
          <td data-label="Base (excl. VAT)" className="money num">
            {reportMoney(row.base, currency)}
          </td>
          <td data-label="VAT" className="money num">
            {reportMoney(row.vat, currency)}
          </td>
        </tr>
      ))}
      <tr className="report-total">
        <th scope="row">Total {currency}</th>
        <td data-label="Currency">{currency}</td>
        <td data-label="Records" className="num" />
        <td data-label="Base (excl. VAT)" className="money num">
          {reportMoney(summary.totalBase, currency)}
        </td>
        <td data-label="VAT" className="money num">
          {reportMoney(summary.totalVat, currency)}
        </td>
      </tr>
      {summary.difference !== 0 ? (
        <tr className="report-diff">
          <th scope="row">
            Difference to the period VAT total ({reportMoney(summary.periodVat, currency)})
          </th>
          <td data-label="Currency">{currency}</td>
          <td data-label="Records" className="num" />
          <td data-label="Base (excl. VAT)" className="num" />
          <td data-label="Difference" className="money num">
            {reportMoney(summary.difference, currency)}
          </td>
        </tr>
      ) : null}
    </>
  );
}
