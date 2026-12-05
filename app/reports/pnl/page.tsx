// Profit & loss per month or quarter of a year, per currency (lib/pnl.ts). Needs pnl.view.

import { NoPermissionPanel, ReportStyles } from '../../components/AccountingReportPage';
import { Shell } from '../../components/Shell';

import { reportPageUser } from '@/lib/accounting/page-access';
import { isCurrencyCode, reportMoney } from '@/lib/btw';
import { publicErrorMessage } from '@/lib/errors';
import { todayIso } from '@/lib/format';
import { can } from '@/lib/permissions';
import {
  PNL_BASIS_LABELS,
  getPnlReport,
  parsePnlBasis,
  parsePnlGranularity,
  parsePnlYear,
  undatedRevenueText,
  type PnlCurrency,
  type PnlLine,
  type PnlReport,
} from '@/lib/pnl';
import { MAX_REPORT_YEAR, MIN_REPORT_YEAR } from '@/lib/report-range';

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const TITLE = 'Profit & Loss';
const SUBTITLE = 'Revenue from customer invoices minus bookable goods and expenses, per period and currency.';

const PNL_CSS = `
.pnl-bars { min-width: 120px; }
.pnl-bars .bar-track, .pnl-bars .bar-fill { display: block; }
.pnl-bars .bar-track { margin-top: 3px; }
.pnl-bars .bar-fill.is-zero { min-width: 0; }
.pnl-bars .pnl-cost { background: linear-gradient(90deg, #b45309, #f59e0b); }
.pnl-legend { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12px; margin-top: 10px; }
.pnl-legend span::before { content: ""; display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; vertical-align: -1px; background: linear-gradient(90deg, #3651d4, #06b6d4); }
.pnl-legend span.cost::before { background: linear-gradient(90deg, #b45309, #f59e0b); }
.pnl-neg { color: var(--danger); }
`;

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

function signedClass(n: number, base = 'money num') {
  return n < 0 ? `${base} pnl-neg` : base;
}

export default async function PnlPage({ searchParams }: Props) {
  // No session: to /login (back here afterwards) instead of a "no permission" panel.
  const user = await reportPageUser('/reports/pnl');
  if (!can(user.role, 'pnl.view')) {
    return (
      <Shell title={TITLE} crumb="Reports" subtitle={SUBTITLE}>
        <NoPermissionPanel permission="pnl.view" />
      </Shell>
    );
  }

  const params = await searchParams;
  const year = parsePnlYear(params.year);
  const granularity = parsePnlGranularity(Array.isArray(params.by) ? params.by[0] : params.by);
  const basis = parsePnlBasis(Array.isArray(params.basis) ? params.basis[0] : params.basis);

  let report: PnlReport | null = null;
  let error: string | null = null;
  try {
    report = await getPnlReport(year, granularity, basis);
  } catch (e) {
    error = publicErrorMessage(e, 'Could not load the profit & loss report', 'page /reports/pnl');
  }

  return (
    <Shell
      title={TITLE}
      crumb="Reports"
      subtitle={SUBTITLE}
      actions={
        report ? (
          <a className="btn ghost" href={exportHref(report)}>
            Download CSV
          </a>
        ) : null
      }
    >
      <ReportStyles />
      <style>{PNL_CSS}</style>

      <section className="panel no-print" aria-label="Profit and loss period">
        <form method="get" className="report-controls">
          <label className="report-field">
            Year
            <select name="year" defaultValue={String(year)}>
              {yearOptions(year).map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
          <label className="report-field">
            Per
            <select name="by" defaultValue={granularity}>
              <option value="quarter">Quarter</option>
              <option value="month">Month</option>
            </select>
          </label>
          <label className="report-field">
            Revenue basis
            <select name="basis" defaultValue={basis}>
              <option value="invoiced">Invoiced (invoice date)</option>
              <option value="paid">Paid (payment date)</option>
            </select>
          </label>
          <button className="btn" type="submit">
            Show
          </button>
        </form>
      </section>

      {error || !report ? (
        <div className="panel error-panel">
          <div className="panel-head">
            <h2>The profit &amp; loss report could not be loaded</h2>
            <span className="pill">Database</span>
          </div>
          <div className="msg" role="alert">
            {error}
          </div>
        </div>
      ) : (
        <PnlBody report={report} />
      )}
    </Shell>
  );
}

function PnlBody({ report }: { report: PnlReport }) {
  return (
    <>
      {!report.invoiceVatColumns ? (
        <section className="panel report-warn" role="status">
          <div className="panel-head">
            <h2>Customer invoices have no VAT split yet</h2>
            <span className="pill">Migration 002</span>
          </div>
          <p className="report-notice">
            Run the n8n workflow &ldquo;DB Migrations v2&rdquo; (migration 002_phase3). Until then every customer
            invoice is counted at its total incl. VAT under &ldquo;Revenue, VAT unknown&rdquo;, and output VAT shows 0.
          </p>
        </section>
      ) : null}

      {report.revenueUnavailable ? (
        <section className="panel report-warn" role="status">
          <div className="panel-head">
            <h2>Revenue not available</h2>
          </div>
          <p className="report-notice">{report.revenueUnavailable}</p>
        </section>
      ) : null}

      <UndatedRevenueWarning report={report} />

      <section className="panel">
        <div className="panel-head">
          <h2>How this is calculated</h2>
          <span className="pill">
            {report.year} · per {report.granularity} · {PNL_BASIS_LABELS[report.basis]}
          </span>
        </div>
        <ul className="report-notice muted">
          <li>
            Revenue: customer invoices except those still sending or failed,{' '}
            {report.basis === 'paid'
              ? 'only paid invoices, by payment date (Amsterdam).'
              : 'by invoice date (else the day the invoice was sent, Amsterdam).'}{' '}
            Excl. VAT where the VAT split is known; other invoices are shown at their total incl. VAT as
            &ldquo;VAT unknown&rdquo; and counted in the result as they are.
          </li>
          <li>
            Costs: bookable goods and expense invoices (no duplicates, manual review or voided records) by invoice date,
            excl. VAT. Records without any VAT information are taken at their total and listed as &ldquo;costs, VAT
            unknown&rdquo;.
          </li>
          <li>VAT position = output VAT on customer invoices minus input VAT on goods and expenses. An estimate, not a VAT return.</li>
          <li>Amounts in different currencies are never added together.</li>
        </ul>
      </section>

      {report.currencies.length ? (
        report.currencies.map((cur) => <PnlCurrencyPanel key={cur.currency} data={cur} />)
      ) : (
        <div className="empty panel">
          <strong>Nothing to show for {report.year}.</strong>
          No customer invoices or bookable costs fall in this year.
        </div>
      )}
    </>
  );
}

function UndatedRevenueWarning({ report }: { report: PnlReport }) {
  const rows = report.undatedRevenue;
  if (!rows.length) return null;
  const count = rows.reduce((sum, row) => sum + row.count, 0);
  return (
    <section className="panel report-warn" role="status">
      <div className="panel-head">
        <h2>{undatedRevenueText(report.basis, count)}</h2>
        <span className="pill">All years</span>
      </div>
      <p className="report-notice">
        {rows.map((row) => `${row.count} × ${reportMoney(row.total, row.currency)}`).join(' · ')} (total incl. VAT).{' '}
        {report.basis === 'paid'
          ? 'Invoices marked paid before payment dates were recorded have no paid_at, so the Paid basis cannot place them in a period. The Invoiced basis still counts them.'
          : 'Add an invoice date to place them in a period.'}
      </p>
    </section>
  );
}

function PnlCurrencyPanel({ data }: { data: PnlCurrency }) {
  const { currency, periods, total } = data;
  const max = Math.max(1, ...periods.map((p) => Math.max(p.revenueExcl + p.revenueVatUnknown, p.costs)));
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / max) * 100)).toFixed(1)}%`;

  return (
    <section className="panel" aria-labelledby={`pnl-${currency}`}>
      <div className="panel-head">
        <h2 id={`pnl-${currency}`}>
          {currency}
          {isCurrencyCode(currency) ? null : <span className="muted"> (unrecognised currency)</span>}
        </h2>
        <span className="pill">{total.label}</span>
      </div>

      <div className="kpis">
        <div className="kpi is-primary">
          <div className="kpi-label">Revenue excl. VAT</div>
          <div className="kpi-value">{reportMoney(total.revenueExcl, currency)}</div>
          <div className="kpi-hint">{total.invoiceCount - total.revenueVatUnknownCount} invoices with VAT split</div>
        </div>
        <div className={total.revenueVatUnknown > 0 ? 'kpi is-warn' : 'kpi'}>
          <div className="kpi-label">Revenue, VAT unknown</div>
          <div className="kpi-value">{reportMoney(total.revenueVatUnknown, currency)}</div>
          <div className="kpi-hint">{total.revenueVatUnknownCount} invoices, total incl. VAT</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Costs excl. VAT</div>
          <div className="kpi-value">{reportMoney(total.costs, currency)}</div>
          <div className="kpi-hint">
            Goods {reportMoney(total.goods, currency)} · Expenses {reportMoney(total.expenses, currency)}
            {total.costsVatUnknownCount > 0 ? (
              <>
                <br />
                {total.costsVatUnknownCount} records at total ({reportMoney(total.costsVatUnknown, currency)}), VAT unknown
              </>
            ) : null}
          </div>
        </div>
        <div className={total.result >= 0 ? 'kpi is-success' : 'kpi is-warn'}>
          <div className="kpi-label">Result</div>
          <div className="kpi-value">{reportMoney(total.result, currency)}</div>
          <div className="kpi-hint">
            {total.revenueVatUnknown > 0 || total.costsVatUnknown > 0
              ? 'Estimate: includes amounts with unknown VAT'
              : 'Revenue minus costs'}
          </div>
        </div>
        <div className="kpi">
          <div className="kpi-label">VAT position (estimate)</div>
          <div className="kpi-value">{reportMoney(total.vatPosition, currency)}</div>
          <div className="kpi-hint">
            Output {reportMoney(total.outputVat, currency)} · Input {reportMoney(total.inputVat, currency)}
          </div>
        </div>
      </div>

      <div className="table-wrap cards">
        <table>
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col" className="num">
                Revenue excl. VAT
              </th>
              <th scope="col" className="num">
                Revenue, VAT unknown
              </th>
              <th scope="col" className="num">
                Goods
              </th>
              <th scope="col" className="num">
                Expenses
              </th>
              <th scope="col" className="num">
                Costs
              </th>
              <th scope="col" className="num">
                Result
              </th>
              <th scope="col" className="num">
                Output VAT
              </th>
              <th scope="col" className="num">
                Input VAT
              </th>
              <th scope="col" className="num">
                VAT position
              </th>
              <th scope="col">Revenue / costs</th>
            </tr>
          </thead>
          <tbody>
            {periods.map((p) => (
              <PnlRow key={p.key} line={p} currency={currency} revenueWidth={pct(p.revenueExcl + p.revenueVatUnknown)} costWidth={pct(p.costs)} />
            ))}
            <PnlRow line={total} currency={currency} isTotal />
          </tbody>
        </table>
      </div>
      <p className="muted pnl-legend" aria-hidden="true">
        <span>Revenue (excl. VAT + VAT unknown)</span>
        <span className="cost">Costs excl. VAT</span>
      </p>
    </section>
  );
}

function PnlRow({
  line,
  currency,
  isTotal,
  revenueWidth,
  costWidth,
}: {
  line: PnlLine;
  currency: string;
  isTotal?: boolean;
  revenueWidth?: string;
  costWidth?: string;
}) {
  return (
    <tr className={isTotal ? 'report-total' : undefined}>
      <th scope="row">{line.label}</th>
      <td data-label="Revenue excl. VAT" className="money num">
        {reportMoney(line.revenueExcl, currency)}
      </td>
      <td data-label="Revenue, VAT unknown" className="money num muted">
        {reportMoney(line.revenueVatUnknown, currency)}
      </td>
      <td data-label="Goods" className="money num muted">
        {reportMoney(line.goods, currency)}
      </td>
      <td data-label="Expenses" className="money num muted">
        {reportMoney(line.expenses, currency)}
      </td>
      <td data-label="Costs" className="money num">
        {reportMoney(line.costs, currency)}
      </td>
      <td data-label="Result" className={signedClass(line.result, 'money num strong')}>
        {reportMoney(line.result, currency)}
      </td>
      <td data-label="Output VAT" className="money num muted">
        {reportMoney(line.outputVat, currency)}
      </td>
      <td data-label="Input VAT" className="money num muted">
        {reportMoney(line.inputVat, currency)}
      </td>
      <td data-label="VAT position" className={signedClass(line.vatPosition)}>
        {reportMoney(line.vatPosition, currency)}
      </td>
      <td data-label="Revenue / costs" className="pnl-bars">
        {isTotal ? null : (
          <span
            role="img"
            aria-label={`Revenue ${reportMoney(line.revenueExcl + line.revenueVatUnknown, currency)}, costs ${reportMoney(line.costs, currency)}`}
          >
            <span className="bar-track">
              <span className={revenueWidth === '0.0%' ? 'bar-fill is-zero' : 'bar-fill'} style={{ width: revenueWidth }} />
            </span>
            <span className="bar-track">
              <span
                className={costWidth === '0.0%' ? 'bar-fill pnl-cost is-zero' : 'bar-fill pnl-cost'}
                style={{ width: costWidth }}
              />
            </span>
          </span>
        )}
      </td>
    </tr>
  );
}
