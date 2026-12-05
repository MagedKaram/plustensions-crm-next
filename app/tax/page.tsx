// Goods overview: KPIs, top suppliers, monthly spend and status summary over bookable records
// (no duplicates, no manual review, not voided), per currency. ?include=all also counts
// duplicates and manual review (voided records never count).

import Link from 'next/link';

import { Shell } from '../components/Shell';
import { UndatedNotice } from '../components/accounting/parts';

import { parseIncludeMode, type IncludeMode } from '@/lib/accounting/bookable';
import { exportQueryString } from '@/lib/accounting/export';
import { barWidthsByCurrency } from '@/lib/accounting/format';
import { GOODS } from '@/lib/accounting/kinds';
import { requireAccountingPage, taxOverviewReturnPath } from '@/lib/accounting/page-access';
import type { AccountingOverview } from '@/lib/accounting/stats';
import { publicErrorMessage } from '@/lib/errors';
import { money, moneyByCurrency } from '@/lib/format';
import { can } from '@/lib/permissions';
import { getTaxOverview } from '@/lib/tax';

export const dynamic = 'force-dynamic';

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function perCurrency(rows: Array<{ currency: string; amount: string | number | null }>) {
  return rows.length ? moneyByCurrency(rows) : money(0);
}

function IncludeToggle({ mode }: { mode: IncludeMode }) {
  return (
    <p className="result-meta" style={{ margin: '0 0 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <span>
        {mode === 'all'
          ? 'Totals include duplicates and records waiting for manual review.'
          : 'Totals count bookable records only (no duplicates, no manual review, not voided).'}
      </span>
      <Link className="btn ghost small" href={mode === 'all' ? '/tax' : '/tax?include=all'}>
        {mode === 'all' ? 'Count bookable records only' : 'Include duplicates / manual review'}
      </Link>
    </p>
  );
}

function ExcludedLine({ data }: { data: AccountingOverview }) {
  const excludedCount = data.excluded.reduce((n, row) => n + Number(row.count || 0), 0);
  const parts: string[] = [];
  if (excludedCount > 0) {
    const amount = perCurrency(data.excluded.map((row) => ({ currency: row.currency, amount: row.total })));
    parts.push(`${excludedCount} duplicate / manual review record(s) (${amount}) are not included.`);
  }
  if (data.counts.voided > 0) parts.push(`${data.counts.voided} voided record(s) are never counted.`);
  if (data.counts.undated > 0) parts.push(`${data.counts.undated} record(s) have no invoice date and are missing from the monthly figures.`);
  if (!parts.length) return null;
  return (
    <p className="muted" role="note" style={{ margin: '-8px 0 18px', fontSize: 12.5 }}>
      {parts.join(' ')}
    </p>
  );
}

export default async function TaxOverview({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const mode = parseIncludeMode(first((await searchParams).include));
  // Page render: redirect (login / denied) instead of throwing into app/error.tsx.
  const user = await requireAccountingPage(taxOverviewReturnPath(mode));

  let data: AccountingOverview | null = null;
  let error: string | null = null;

  try {
    data = await getTaxOverview(mode);
  } catch (e) {
    error = publicErrorMessage(e, 'Could not load data from the database', 'page /tax');
  }

  const canExport = can(user.role, 'accounting.export');
  const canFullIban = canExport && can(user.role, 'accounting.export_full_iban');
  const exportQuery = exportQueryString({ include: mode });

  const actions = (
    <>
      {canExport ? (
        <a className="btn ghost" href={`/api/tax/export${exportQuery ? `?${exportQuery}` : ''}`} title="IBANs are masked">
          Export CSV
        </a>
      ) : null}
      {canFullIban ? (
        <a className="btn ghost" href={`/api/tax/export?${exportQueryString({ include: mode }, true)}`} title="Same export with full IBANs">
          Export with full IBAN
        </a>
      ) : null}
      {can(user.role, 'accounting.upload') ? (
        <Link className="btn" href="/tax/upload">
          Upload invoice
        </Link>
      ) : null}
    </>
  );

  const suppliers = data?.suppliers ?? [];
  const months = data?.months ?? [];
  // Bars compare amounts within one currency only (never EUR against USD).
  const supplierBars = barWidthsByCurrency(suppliers);
  const monthBars = barWidthsByCurrency(months);
  const totals = data?.totals ?? [];
  const count = totals.reduce((n, row) => n + Number(row.count || 0), 0);
  const monthCount = totals.reduce((n, row) => n + Number(row.month_count || 0), 0);

  return (
    <Shell
      title="Goods Invoices Overview"
      subtitle="Goods invoices, VAT and spend extracted by the n8n pipeline."
      crumb="Goods Invoices Overview"
      actions={actions}
    >
      {error || !data ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head">
            <h2>We could not reach the tax database</h2>
            <span className="pill">Connection</span>
          </div>
          <p className="muted">
            Check <code>TAX_DATABASE_URL</code> (or <code>DATABASE_URL</code>) and that the table <code>{GOODS.table}</code> exists.
          </p>
          <div className="msg">{error}</div>
        </div>
      ) : (
        <>
          <UndatedNotice cfg={GOODS} count={data.counts.undated} />

          <IncludeToggle mode={mode} />

          <section className="kpis" aria-label="Key figures">
            <div className="kpi is-primary">
              <div className="kpi-label">Invoices counted</div>
              <div className="kpi-value">{count}</div>
              <div className="kpi-hint">{`${data.counts.records} records in total (not voided)`}</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Total spend</div>
              <div className="kpi-value">{perCurrency(totals.map((t) => ({ currency: t.currency, amount: t.total })))}</div>
              <div className="kpi-hint">Including VAT</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Total VAT</div>
              <div className="kpi-value">{perCurrency(totals.map((t) => ({ currency: t.currency, amount: t.vat })))}</div>
              <div className="kpi-hint">Recoverable VAT</div>
            </div>
            <div className="kpi is-success">
              <div className="kpi-label">This month</div>
              <div className="kpi-value">{perCurrency(totals.map((t) => ({ currency: t.currency, amount: t.month_total })))}</div>
              <div className="kpi-hint">{`${monthCount} invoices`}</div>
            </div>
            <div className="kpi is-warn">
              <div className="kpi-label">Needs attention</div>
              <div className="kpi-value">
                {data.counts.manual_review} / {data.counts.duplicates}
              </div>
              <div className="kpi-hint">
                <Link href="/tax/invoices?status=manual_review">Review</Link> /{' '}
                <Link href="/tax/invoices?status=duplicate">duplicates</Link>
              </div>
            </div>
          </section>

          <ExcludedLine data={data} />

          <div className="grid-2">
            <div className="panel">
              <div className="panel-head">
                <h2>Top suppliers</h2>
                <span className="pill">By spend</span>
              </div>
              {suppliers.length ? (
                <div className="table-wrap cards">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Supplier</th>
                        <th scope="col" className="num">Invoices</th>
                        <th scope="col" className="num">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {suppliers.map((s, i) => (
                        <tr key={`${s.company_name || 'unknown'}-${s.currency}`}>
                          <td data-label="Supplier">
                            <span className="strong">{s.company_name || 'Unknown supplier'}</span>
                            <div className="bar-track" aria-hidden="true">
                              <div className="bar-fill" style={{ width: `${supplierBars[i]}%` }} />
                            </div>
                          </td>
                          <td data-label="Invoices" className="num">{s.invoices}</td>
                          <td data-label="Total" className="money num">{money(s.total, s.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty">
                  <strong>No suppliers yet</strong>Process an invoice to see spend by supplier.
                </div>
              )}
            </div>

            <div className="panel">
              <div className="panel-head">
                <h2>Status summary</h2>
                <span className="pill">Workflow health</span>
              </div>
              {data.statuses.length ? (
                <div className="table-wrap cards">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Status</th>
                        <th scope="col" className="num">Records</th>
                        <th scope="col" className="num">Counted in totals</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.statuses.map((row) => (
                        <tr key={row.status}>
                          <td data-label="Status">
                            <span className={`badge ${row.status}`}>{row.status.replace('_', ' ')}</span>
                          </td>
                          <td data-label="Records" className="num strong">{row.count}</td>
                          <td data-label="Counted in totals" className="num">{row.counted}</td>
                        </tr>
                      ))}
                      {data.counts.voided > 0 ? (
                        <tr>
                          <td data-label="Status">
                            <span className="badge failed">voided</span>
                          </td>
                          <td data-label="Records" className="num strong">{data.counts.voided}</td>
                          <td data-label="Counted in totals" className="num">0</td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty">
                  <strong>No status data</strong>Records appear once invoices are processed.
                </div>
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>Monthly spend</h2>
              <span className="pill">Last 6 months with invoices</span>
            </div>
            {months.length ? (
              <div className="table-wrap cards">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Month</th>
                      <th scope="col" className="num">Total</th>
                      <th scope="col" className="num">VAT</th>
                    </tr>
                  </thead>
                  <tbody>
                    {months.map((m, i) => (
                      <tr key={`${m.month}-${m.currency}`}>
                        <td data-label="Month">
                          <span className="strong mono">{m.month}</span>
                          <div className="bar-track" aria-hidden="true">
                            <div className="bar-fill" style={{ width: `${monthBars[i]}%` }} />
                          </div>
                        </td>
                        <td data-label="Total" className="money num">{money(m.total, m.currency)}</td>
                        <td data-label="VAT" className="money muted num">{money(m.vat, m.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty">
                <strong>No dated invoices</strong>Monthly spend needs invoice dates.
              </div>
            )}
          </div>
        </>
      )}
    </Shell>
  );
}
