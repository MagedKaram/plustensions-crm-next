// Goods overview: this quarter's goods and VAT, what waits for a check, goods per month and the
// top suppliers, over bookable records (no duplicates, no manual review, not voided), per currency.
// ?include=all also counts duplicates and manual review (voided records never count).

import type { Metadata } from 'next';
import Link from 'next/link';
import { Fragment } from 'react';

import { UI } from '../components/NavIcon';
import { Shell } from '../components/Shell';
import { UndatedNotice } from '../components/accounting/parts';
import { BarList, ChartTable, ColumnChart, Sparkline } from '../components/charts/Charts';
import { BigMoney } from '../components/invoices/Dashboard';
import { statusLabel } from '../components/invoices/ListPanels';
import { amountsOf, countIn, lastMonthKeys, leadingCurrency, monthLabel, monthsBackStart, plural, quarterRange } from '../components/purchases/period';

import { parseIncludeMode, type IncludeMode } from '@/lib/accounting/bookable';
import { exportQueryString } from '@/lib/accounting/export';
import { GOODS } from '@/lib/accounting/kinds';
import { requireAccountingPage, taxOverviewReturnPath } from '@/lib/accounting/page-access';
import type { AccountingOverview, MonthCountTotals, RangeTotals } from '@/lib/accounting/stats';
import { publicErrorMessage } from '@/lib/errors';
import { money, todayIso } from '@/lib/format';
import { can } from '@/lib/permissions';
import { getGoodsMonthTotals, getGoodsRangeTotals, getTaxOverview } from '@/lib/tax';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Goods overview' };

type SearchParams = Record<string, string | string[] | undefined>;
type Amounts = Array<{ currency: string; amount: number }>;

const MONTHS = 12;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

const amountIn = (amounts: Amounts, currency: string) => amounts.find((a) => a.currency === currency)?.amount ?? 0;

function AlsoLine({ amounts, currency }: { amounts: Amounts; currency: string }) {
  const rest = amounts.filter((a) => a.currency !== currency && a.amount);
  if (!rest.length) return null;
  return <span className="sub">{`Also ${rest.map((a) => money(a.amount, a.currency)).join(', ')}`}</span>;
}

function Cards({
  data,
  quarter,
  quarterLabel,
  months,
  monthKeys,
  currency,
}: {
  data: AccountingOverview;
  quarter: RangeTotals[];
  quarterLabel: string;
  months: MonthCountTotals[];
  monthKeys: string[];
  currency: string;
}) {
  const quarterTotal = amountsOf(quarter, (t) => t.total);
  const quarterVat = amountsOf(quarter, (t) => t.vat);
  const quarterCount = countIn(quarter, currency, (t) => t.count);
  const monthTotal = amountsOf(data.totals, (t) => t.month_total);
  const monthCount = countIn(data.totals, currency, (t) => t.month_count);
  const trend = monthKeys.map((key) => Number(months.find((m) => m.month === key && m.currency === currency)?.total ?? 0));
  const review = data.counts.manual_review;
  const duplicates = data.counts.duplicates;

  return (
    <section className="kpis" aria-label="Goods totals">
      <div className="kpi is-primary">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.coins}</span>
          <span className="kpi-label">{`Goods in ${quarterLabel}`}</span>
        </div>
        <div className="kpi-value">
          <BigMoney amount={amountIn(quarterTotal, currency)} currency={currency} />
        </div>
        <div className="kpi-hint">
          {`${plural(quarterCount, 'invoice')} in ${currency}, including VAT`}
          <AlsoLine amounts={quarterTotal} currency={currency} />
        </div>
      </div>

      <div className="kpi">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.inbox}</span>
          <span className="kpi-label">{`VAT in ${quarterLabel}`}</span>
        </div>
        <div className="kpi-value">
          <BigMoney amount={amountIn(quarterVat, currency)} currency={currency} />
        </div>
        <div className="kpi-hint">
          VAT paid on goods this quarter
          <AlsoLine amounts={quarterVat} currency={currency} />
        </div>
      </div>

      <div className="kpi">
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{UI.trend}</span>
          <span className="kpi-label">Goods this month</span>
        </div>
        <div className="kpi-value">
          <BigMoney amount={amountIn(monthTotal, currency)} currency={currency} />
        </div>
        <div className="kpi-hint">
          {`${plural(monthCount, 'invoice')} in ${currency} so far`}
          <AlsoLine amounts={monthTotal} currency={currency} />
        </div>
        <div className="kpi-foot" style={{ display: 'block' }}>
          <Sparkline values={trend} />
        </div>
      </div>

      <div className={`kpi ${review ? 'is-warn' : 'is-success'}`}>
        <div className="kpi-top">
          <span className="kpi-icon" aria-hidden="true">{review ? UI.alert : UI.check}</span>
          <span className="kpi-label">Needs review</span>
        </div>
        <div className="kpi-value">{review}</div>
        <div className="kpi-hint">{review ? 'Waiting for a check before they count' : 'Nothing is waiting for a check'}</div>
        <div className="kpi-foot">
          <span>{duplicates ? plural(duplicates, 'duplicate') : 'No duplicates'}</span>
          {review ? (
            <Link href="/tax/invoices?status=manual_review">Review them</Link>
          ) : duplicates ? (
            <Link href="/tax/invoices?status=duplicate">Show duplicates</Link>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function MonthChart({ months, monthKeys, currency, year }: { months: MonthCountTotals[]; monthKeys: string[]; currency: string; year: number }) {
  const values = Object.fromEntries(
    monthKeys.map((key) => [key, { total: Number(months.find((m) => m.month === key && m.currency === currency)?.total ?? 0) }]),
  );
  const otherCurrencies = [...new Set(months.filter((m) => m.currency !== currency).map((m) => m.currency))];
  const fmt = (v: number) => money(v, currency);
  const hasData = months.length > 0;

  return (
    <section className="panel" aria-labelledby="goods-month-title">
      <div className="panel-head">
        <div>
          <h2 id="goods-month-title">Goods per month</h2>
          <p>{`${currency}, including VAT, by invoice date.`}</p>
        </div>
      </div>
      {hasData ? (
        <>
          <ColumnChart
            label={`Goods per month in ${currency}`}
            categories={monthKeys.map((key, i) => ({ key, label: monthLabel(key, year), current: i === monthKeys.length - 1 }))}
            series={[{ key: 'total', label: 'Goods', color: 'var(--series-1)' }]}
            values={values}
            format={fmt}
            legend={false}
            height={190}
          />
          {otherCurrencies.length ? <p className="chart-note">{`Invoices in ${otherCurrencies.join(', ')} are in the table.`}</p> : null}
          <ChartTable>
            <table>
              <caption className="visually-hidden">Goods per month and currency</caption>
              <thead>
                <tr>
                  <th scope="col">Month</th>
                  <th scope="col">Currency</th>
                  <th scope="col" className="num">Total</th>
                  <th scope="col" className="num">VAT</th>
                  <th scope="col" className="num">Invoices</th>
                </tr>
              </thead>
              <tbody>
                {monthKeys.flatMap((key) => {
                  const lines = months.filter((m) => m.month === key);
                  if (!lines.length) {
                    return [
                      <tr key={key}>
                        <th scope="row">{monthLabel(key, year)}</th>
                        <td>{currency}</td>
                        <td className="num money">{money(0, currency)}</td>
                        <td className="num money">{money(0, currency)}</td>
                        <td className="num">0</td>
                      </tr>,
                    ];
                  }
                  return lines.map((m) => (
                    <tr key={`${key}-${m.currency}`}>
                      <th scope="row">{monthLabel(key, year)}</th>
                      <td>{m.currency}</td>
                      <td className="num money">{money(m.total, m.currency)}</td>
                      <td className="num money">{money(m.vat, m.currency)}</td>
                      <td className="num">{m.count}</td>
                    </tr>
                  ));
                })}
              </tbody>
            </table>
          </ChartTable>
        </>
      ) : (
        <div className="empty">
          <strong>No dated goods invoices in the last 12 months</strong>
          Goods show up here by month once their invoices have a date.
        </div>
      )}
    </section>
  );
}

function SupplierChart({ data, currency, canUpload }: { data: AccountingOverview; currency: string; canUpload: boolean }) {
  const rows = data.suppliers.filter((s) => s.currency === currency).slice(0, 6);
  const fmt = (v: number) => money(v, currency);
  return (
    <section className="panel" aria-labelledby="goods-supplier-title">
      <div className="panel-head">
        <div>
          <h2 id="goods-supplier-title">Top suppliers</h2>
          <p>{`Most spent, ${currency}, all time.`}</p>
        </div>
      </div>
      {rows.length ? (
        <>
          <BarList
            label={`Suppliers with the most goods in ${currency}`}
            format={fmt}
            items={rows.map((s) => ({
              key: `${s.company_name ?? 'unknown'}-${s.currency}`,
              label: s.company_name || 'Unknown supplier',
              href: s.company_name ? `/tax/invoices?q=${encodeURIComponent(s.company_name)}` : undefined,
              value: fmt(Number(s.total)),
              note: plural(Number(s.invoices), 'invoice'),
              parts: [{ key: 'total', label: 'Goods', value: Number(s.total), color: 'var(--series-1)' }],
            }))}
          />
          <ChartTable>
            <table>
              <caption className="visually-hidden">Top suppliers by spend</caption>
              <thead>
                <tr>
                  <th scope="col">Supplier</th>
                  <th scope="col">Currency</th>
                  <th scope="col" className="num">Total</th>
                  <th scope="col" className="num">Invoices</th>
                </tr>
              </thead>
              <tbody>
                {data.suppliers.map((s) => (
                  <tr key={`${s.company_name ?? 'unknown'}-${s.currency}`}>
                    <th scope="row">{s.company_name || 'Unknown supplier'}</th>
                    <td>{s.currency}</td>
                    <td className="num money">{money(s.total, s.currency)}</td>
                    <td className="num">{s.invoices}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ChartTable>
        </>
      ) : (
        <div className="empty">
          <strong>No suppliers yet</strong>
          Upload a goods invoice to see who you buy from most.
          {canUpload ? (
            <div className="btn-row">
              <Link className="btn small" href="/tax/upload">
                Upload an invoice
              </Link>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function StatusPanel({ data }: { data: AccountingOverview }) {
  const statuses = data.statuses;
  const link = (status: string) => `/tax/invoices?status=${status}`;
  return (
    <section className="panel" aria-labelledby="goods-status-title">
      <div className="panel-head">
        <div>
          <h2 id="goods-status-title">Where your goods invoices stand</h2>
          <p>{`${plural(data.counts.records, 'goods invoice')} in total, voided ones not included.`}</p>
        </div>
      </div>
      {statuses.length || data.counts.voided ? (
        <dl className="dl pt-status-dl">
          {statuses.map((row) => (
            <Fragment key={row.status}>
              <dt>
                {['success', 'manual_review', 'duplicate'].includes(row.status) ? (
                  <Link href={link(row.status)}>{statusLabel(row.status)}</Link>
                ) : (
                  statusLabel(row.status)
                )}
              </dt>
              <dd>
                <span className="strong">{row.count}</span>
                <span className="muted">{row.counted === row.count ? ', all counted' : row.counted ? `, ${row.counted} counted` : ', not counted'}</span>
              </dd>
            </Fragment>
          ))}
          {data.counts.voided ? (
            <>
              <dt>Voided</dt>
              <dd>
                <span className="strong">{data.counts.voided}</span>
                <span className="muted">, never counted</span>
              </dd>
            </>
          ) : null}
          {data.counts.undated ? (
            <>
              <dt>
                <Link href="/tax/invoices?undated=1">Without a date</Link>
              </dt>
              <dd>
                <span className="strong">{data.counts.undated}</span>
                <span className="muted">, left out of the months and quarters</span>
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <div className="empty">
          <strong>No goods invoices yet</strong>
          Uploaded invoices show up here once they are read.
        </div>
      )}
    </section>
  );
}

function PerCurrency({ amounts }: { amounts: Amounts }) {
  if (!amounts.length) return <span className="muted">None yet</span>;
  return (
    <>
      {amounts.map((a) => (
        <span key={a.currency} className="money pt-line">
          {money(a.amount, a.currency)}
        </span>
      ))}
    </>
  );
}

function CountingPanel({ data, mode }: { data: AccountingOverview; mode: IncludeMode }) {
  const excludedCount = data.excluded.reduce((n, row) => n + Number(row.count || 0), 0);
  const excludedAmounts = amountsOf(data.excluded, (r) => r.total).filter((a) => a.amount);
  const countedAllTime = data.totals.reduce((n, t) => n + Number(t.count || 0), 0);
  return (
    <section className="panel" aria-labelledby="goods-count-title">
      <div className="panel-head">
        <div>
          <h2 id="goods-count-title">What the totals count</h2>
          <p>All time, one line per currency.</p>
        </div>
      </div>
      <div className="stack">
        <dl className="dl">
          <dt>Invoices counted</dt>
          <dd>
            <span className="strong">{countedAllTime}</span>
            <span className="muted">{`, of ${plural(data.counts.records, 'goods invoice')} (not voided)`}</span>
          </dd>
          <dt>Total spend</dt>
          <dd>
            <PerCurrency amounts={amountsOf(data.totals, (t) => t.total)} />
          </dd>
          <dt>VAT on it</dt>
          <dd>
            <PerCurrency amounts={amountsOf(data.totals, (t) => t.vat)} />
          </dd>
        </dl>
        <p>
          {mode === 'all'
            ? 'The totals on this page include duplicates and invoices waiting for review. Voided invoices never count.'
            : 'The totals on this page count processed invoices only. Duplicates, invoices waiting for review and voided invoices are left out.'}
        </p>
        {excludedCount > 0 ? (
          <p className="muted">
            {`Left out now: ${plural(excludedCount, 'invoice')}`}
            {excludedAmounts.length ? ` (${excludedAmounts.map((a) => money(a.amount, a.currency)).join(', ')})` : ''}
            {'.'}
          </p>
        ) : null}
        <div className="btn-row">
          <Link className="btn ghost small" href={mode === 'all' ? '/tax' : '/tax?include=all'}>
            {mode === 'all' ? 'Count processed invoices only' : 'Also count duplicates and review'}
          </Link>
        </div>
      </div>
    </section>
  );
}

export default async function TaxOverview({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const mode = parseIncludeMode(first((await searchParams).include));
  // Page render: redirect (login / denied) instead of throwing into app/error.tsx.
  const user = await requireAccountingPage(taxOverviewReturnPath(mode));

  const today = todayIso();
  const quarter = quarterRange(today);
  const monthKeys = lastMonthKeys(today, MONTHS);

  let data: AccountingOverview | null = null;
  let quarterTotals: RangeTotals[] = [];
  let months: MonthCountTotals[] = [];
  let error: string | null = null;

  try {
    [data, quarterTotals, months] = await Promise.all([
      getTaxOverview(mode),
      getGoodsRangeTotals(mode, quarter.from, quarter.to),
      getGoodsMonthTotals(mode, monthsBackStart(today, MONTHS)),
    ]);
  } catch (e) {
    error = publicErrorMessage(e, 'Could not load data from the database', 'page /tax');
  }

  const canExport = can(user.role, 'accounting.export');
  const canFullIban = canExport && can(user.role, 'accounting.export_full_iban');
  const canUpload = can(user.role, 'accounting.upload');
  const exportQuery = exportQueryString({ include: mode });

  const actions = canExport ? (
    <>
      <a className="btn ghost" href={`/api/tax/export${exportQuery ? `?${exportQuery}` : ''}`} title="IBANs are partly hidden.">
        {UI.download}
        Download CSV
      </a>
      {canFullIban ? (
        <a className="btn ghost" href={`/api/tax/export?${exportQueryString({ include: mode }, true)}`} title="The same download with full IBANs.">
          {UI.download}
          Download CSV with full IBAN
        </a>
      ) : null}
    </>
  ) : undefined;

  const currency = data ? leadingCurrency(amountsOf(data.totals, (t) => t.total)) : 'EUR';

  return (
    <Shell title="Goods overview" subtitle="What you bought for stock, the VAT on it and who you buy from." actions={actions}>
      {error || !data ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head">
            <h2>Goods invoices could not be loaded</h2>
            <span className="pill">Database</span>
          </div>
          <p className="muted">
            Check <code>TAX_DATABASE_URL</code> (or <code>DATABASE_URL</code>) and that the table <code>{GOODS.table}</code> exists.
          </p>
          <div className="msg">{error}</div>
        </div>
      ) : (
        <>
          <UndatedNotice cfg={GOODS} count={data.counts.undated} />

          {mode === 'all' ? (
            <p className="alert info" role="status">
              {UI.alert}
              <span>Duplicates and invoices waiting for review are counted in these totals.</span>
            </p>
          ) : null}

          <Cards data={data} quarter={quarterTotals} quarterLabel={quarter.label} months={months} monthKeys={monthKeys} currency={currency} />

          <div className="grid-3-2">
            <MonthChart months={months} monthKeys={monthKeys} currency={currency} year={Number(today.slice(0, 4))} />
            <SupplierChart data={data} currency={currency} canUpload={canUpload} />
          </div>

          <div className="grid-2">
            <StatusPanel data={data} />
            <CountingPanel data={data} mode={mode} />
          </div>
        </>
      )}
    </Shell>
  );
}
