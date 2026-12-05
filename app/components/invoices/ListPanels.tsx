// Server components of the customer-invoice list page (app/page.tsx). No client state here.

import Link from 'next/link';
import { dateTime, money } from '@/lib/format';
import {
  AGING_BUCKETS,
  AGING_LABELS,
  SENDING_LIST_HREF,
  STUCK_SENDING_MINUTES,
  agingHref,
  agingLinkLabel,
  listHref,
  pageWindow,
  sortHref,
  stuckSendingHeading,
  type AgingByCurrency,
  type InvoiceListQuery,
  type InvoiceStats,
  type MonthStat,
  type SendingSummary,
  type SortKey,
  type StatusStat,
} from '@/lib/invoice-list';
import { InvoiceActions } from '../../actions';
import { SortLink } from './SortLink';

type Amounts = Array<{ currency: string; amount: number }>;

/** One line per currency; never a mixed-currency sum. */
export function MoneyLines({ amounts, suffix = '' }: { amounts: Amounts; suffix?: string }) {
  if (!amounts.length) return <>{money(0)}{suffix}</>;
  return (
    <>
      {amounts.map((a, i) => (
        <span key={a.currency}>
          {i > 0 ? ' · ' : ''}
          <span className="money">{money(a.amount, a.currency)}</span>
        </span>
      ))}
      {suffix}
    </>
  );
}

export function statusClass(status: string | null | undefined) {
  const s = String(status || 'other').toLowerCase();
  // 'sending' has no own colour in globals.css: show it like other "in progress" states.
  return s === 'sending' ? 'badge review sending' : `badge ${s.replace(/[^a-z_]/g, '') || 'other'}`;
}

export function StatusBadge({ status }: { status: string | null | undefined }) {
  const s = String(status || '').toLowerCase();
  if (s === 'sending') {
    return (
      <span className={statusClass(s)} title="Outbox: the invoice was saved and the customer e-mail is being sent">
        Sending
      </span>
    );
  }
  return <span className={statusClass(status)}>{status || 'unknown'}</span>;
}

export function InvoiceKpis({ stats, sendingCount }: { stats: InvoiceStats; sendingCount: number }) {
  const collection = stats.total ? Math.round((stats.paid / stats.total) * 100) : 0;
  return (
    <section className="kpis" aria-label="Invoice totals">
      <div className="kpi is-primary">
        <div className="kpi-label">Total invoices</div>
        <div className="kpi-value">{stats.total}</div>
        <div className="kpi-hint">
          All records{sendingCount ? <Link className="sub" href="/?status=sending">{sendingCount} in the sending outbox (not counted)</Link> : null}
        </div>
      </div>
      <div className="kpi is-warn">
        <div className="kpi-label">Pending</div>
        <div className="kpi-value">{stats.pending}</div>
        <div className="kpi-hint">
          <MoneyLines amounts={stats.pendingAmounts} suffix=" outstanding" />
          {stats.pendingNoEmail ? ` · ${stats.pendingNoEmail} without email` : ''}
          {stats.overdue ? (
            <Link className="sub" href="/?status=overdue">
              {stats.overdue} overdue · <MoneyLines amounts={stats.overdueAmounts} />
              {stats.overdueNoEmail ? ` · ${stats.overdueNoEmail} without email` : ''}
            </Link>
          ) : null}
        </div>
      </div>
      <div className="kpi is-success">
        <div className="kpi-label">Paid</div>
        <div className="kpi-value">{stats.paid}</div>
        <div className="kpi-hint"><MoneyLines amounts={stats.paidAmounts} suffix=" received" /></div>
      </div>
      <div className="kpi">
        <div className="kpi-label">Collection rate</div>
        <div className="kpi-value">{collection}%</div>
        <div className="kpi-hint">Paid / total (count)</div>
      </div>
    </section>
  );
}

export function AgingPanel({ aging }: { aging: AgingByCurrency[] }) {
  return (
    <section className="panel" aria-labelledby="aging-title">
      <div className="panel-head"><h2 id="aging-title">Aging of pending invoices</h2><span className="pill">Days overdue</span></div>
      {aging.length ? (
        <div className="table-wrap cards">
          <table>
            <thead>
              <tr>
                <th scope="col">Currency</th>
                {AGING_BUCKETS.map((bucket) => <th scope="col" className="num" key={bucket}>{AGING_LABELS[bucket]}</th>)}
                <th scope="col" className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {aging.map((line) => (
                <tr key={line.currency}>
                  <th scope="row" className="strong" data-label="Currency">{line.currency}</th>
                  {AGING_BUCKETS.map((bucket) => {
                    const cell = line.buckets[bucket];
                    return (
                      <td className="num" key={bucket} data-label={AGING_LABELS[bucket]}>
                        {cell.count ? (
                          <Link href={agingHref(bucket, line.currency)} aria-label={agingLinkLabel(bucket, cell.count, line.currency)}>
                            <span className="money">{money(cell.amount, line.currency)}</span>
                            <span className="sub">{cell.count} invoice{cell.count === 1 ? '' : 's'}</span>
                          </Link>
                        ) : <span className="muted">—</span>}
                      </td>
                    );
                  })}
                  <td className="num" data-label="Total">
                    <span className="money">{money(line.total.amount, line.currency)}</span>
                    <span className="sub">{line.total.count} invoice{line.total.count === 1 ? '' : 's'}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="empty"><strong>Nothing outstanding</strong>No pending invoices.</div>}
    </section>
  );
}

export function StatusOverview({ rows }: { rows: StatusStat[] }) {
  const maxCount = Math.max(...rows.map((r) => r.count), 1);
  return (
    <div className="panel">
      <div className="panel-head"><h2>Status overview</h2><span className="pill">By state</span></div>
      {rows.length ? (
        <div className="table-wrap cards"><table>
          <thead><tr><th scope="col">Status</th><th scope="col" className="num">Count</th><th scope="col" className="num">Amount</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.status}>
                <td data-label="Status"><StatusBadge status={row.status} />
                  <div className="bar-track" aria-hidden="true"><div className="bar-fill" style={{ width: `${(row.count / maxCount) * 100}%` }} /></div>
                </td>
                <td className="num strong" data-label="Count">{row.count}</td>
                <td className="num muted" data-label="Amount">
                  {row.amounts.map((a) => <span className="money" style={{ display: 'block' }} key={a.currency}>{money(a.amount, a.currency)}</span>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      ) : <div className="empty"><strong>No status data</strong>Records appear once invoices exist.</div>}
    </div>
  );
}

export function MonthlyVolume({ rows }: { rows: MonthStat[] }) {
  const multiCurrency = new Set(rows.map((r) => r.currency)).size > 1;
  return (
    <div className="panel">
      <div className="panel-head"><h2>Monthly volume</h2><span className="pill">Last 6 months{multiCurrency ? ' · per currency' : ''}</span></div>
      {rows.length ? (
        <div className="table-wrap cards"><table>
          <thead><tr><th scope="col">Month</th><th scope="col" className="num">Total</th><th scope="col" className="num">Invoices</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.monthKey}-${row.currency}`}>
                <td data-label="Month"><span className="strong mono">{row.month}</span>{multiCurrency ? <span className="sub">{row.currency}</span> : null}
                  <div className="bar-track" aria-hidden="true"><div className="bar-fill" style={{ width: `${row.percent}%` }} /></div>
                </td>
                <td className="money num" data-label="Total">{money(row.amount, row.currency)}</td>
                <td className="num muted" data-label="Invoices">{row.count}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      ) : <div className="empty"><strong>No dated invoices</strong>Monthly volume needs invoice dates.</div>}
    </div>
  );
}

export function StuckSendingPanel({
  summary,
  canResolve,
  canDelete,
}: {
  summary: SendingSummary;
  canResolve: boolean;
  canDelete: boolean;
}) {
  if (!summary.stuck.length) return null;
  return (
    <section className="panel error-panel" role="alert" aria-labelledby="stuck-sending-title">
      <div className="panel-head">
        <h2 id="stuck-sending-title">{stuckSendingHeading(summary.stuck.length, summary.stuckCount)}</h2>
        <span className="pill">Outbox</span>
      </div>
      <p className="sub">
        These invoices were saved, but the customer e-mail step did not finish within {STUCK_SENDING_MINUTES} minutes.
        Check the sent mailbox and n8n. {canResolve
          ? 'If the e-mail went out, use Mark as sent; if not, delete the invoice and submit it again.'
          : 'Ask an admin to resolve them.'}
        {summary.stuckCount > summary.stuck.length ? (
          <> <Link href={SENDING_LIST_HREF}>See every invoice in sending</Link>.</>
        ) : null}
      </p>
      <div className="table-wrap cards">
        <table>
          <thead><tr><th scope="col">Invoice</th><th scope="col">Customer</th><th scope="col" className="num">Total</th><th scope="col">Sending since</th>{canResolve || canDelete ? <th scope="col">Actions</th> : null}</tr></thead>
          <tbody>
            {summary.stuck.map((row) => (
              <tr key={row.invoice_number}>
                <td data-label="Invoice"><Link className="main-cell mono" href={`/invoices/${encodeURIComponent(row.invoice_number)}`}>#{row.invoice_number}</Link></td>
                <td data-label="Customer">{row.customer_name || '—'}<span className="sub">{row.customer_email || 'No email'}</span></td>
                <td className="money num" data-label="Total">{money(row.total, row.currency)}</td>
                <td data-label="Sending since">{dateTime(row.sending_started_at)}</td>
                {canResolve || canDelete ? (
                  <td data-label="Actions">
                    <InvoiceActions invoiceNumber={row.invoice_number} status="sending" canAct={false} canDelete={canDelete} canResolveSending={canResolve} />
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Sortable column header: a link that keeps every filter; aria-sort on the active column. */
export function SortHeader({
  q,
  sortKey,
  label,
  className,
}: {
  q: InvoiceListQuery;
  sortKey: SortKey;
  label: string;
  className?: string;
}) {
  const active = q.sort === sortKey;
  const ariaSort = active ? (q.dir === 'asc' ? 'ascending' : 'descending') : undefined;
  const nextDir = active ? (q.dir === 'asc' ? 'descending' : 'ascending') : 'default order';
  return (
    <th scope="col" className={className} aria-sort={ariaSort}>
      <SortLink href={sortHref(q, sortKey)} label={`Sort by ${label.toLowerCase()}, ${nextDir}`}>
        {label}{active ? (q.dir === 'asc' ? ' ▲' : ' ▼') : ''}
      </SortLink>
    </th>
  );
}

/** First / previous / numbered window / next / last. Unavailable steps are spans with aria-disabled. */
export function Pagination({ q, page, pageCount }: { q: InvoiceListQuery; page: number; pageCount: number }) {
  const step = (label: string, target: number, disabled: boolean, ariaLabel: string) =>
    disabled ? (
      <span className="page-btn disabled" aria-disabled="true">{label}</span>
    ) : (
      <Link className="page-btn" href={listHref(q, { page: target })} aria-label={ariaLabel}>{label}</Link>
    );
  return (
    <nav className="pagination" aria-label="Invoice pages">
      {step('First', 1, page <= 1, 'First page')}
      {step('Previous', page - 1, page <= 1, 'Previous page')}
      {pageWindow(page, pageCount).map((p) =>
        p === page ? (
          <span className="page-btn" aria-current="page" key={p}>{p}</span>
        ) : (
          <Link className="page-btn" href={listHref(q, { page: p })} aria-label={`Page ${p}`} key={p}>{p}</Link>
        ),
      )}
      {step('Next', page + 1, page >= pageCount, 'Next page')}
      {step('Last', pageCount, page >= pageCount, 'Last page')}
      <span>Page {page} of {pageCount}</span>
    </nav>
  );
}
