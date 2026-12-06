// Server components of the customer-invoice list page (app/page.tsx). No client state here.

import Link from 'next/link';
import { dateTime, money, shortDateTime } from '@/lib/format';
import {
  AGING_BUCKETS,
  AGING_LABELS,
  SENDING_LIST_HREF,
  STUCK_SENDING_MINUTES,
  agingHref,
  listHref,
  pageWindow,
  sortHref,
  stuckSendingHeading,
  type AgingByCurrency,
  type InvoiceListQuery,
  type SendingSummary,
  type SortKey,
} from '@/lib/invoice-list';
import { InvoiceActions } from '../../actions';
import { SortLink } from './SortLink';

export function statusClass(status: string | null | undefined) {
  const s = String(status || 'other').toLowerCase();
  // 'sending' has no own colour in globals.css: show it like other "in progress" states.
  return s === 'sending' ? 'badge review sending' : `badge ${s.replace(/[^a-z_]/g, '') || 'other'}`;
}

const STATUS_LABELS: Record<string, string> = {
  paid: 'Paid',
  pending: 'Pending',
  sending: 'Sending',
  failed: 'Failed',
  manual_review: 'Needs review',
  review: 'Needs review',
  duplicate: 'Duplicate',
  voided: 'Voided',
  success: 'Processed',
  overdue: 'Overdue',
};

/** Sentence-case label of a stored status ('manual_review' -> 'Needs review', 'foo_bar' -> 'Foo bar'). */
export function statusLabel(status: string | null | undefined): string {
  const s = String(status || '').trim().toLowerCase();
  if (!s) return 'Unknown';
  if (STATUS_LABELS[s]) return STATUS_LABELS[s];
  const words = s.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function StatusBadge({ status, overdue = false }: { status: string | null | undefined; overdue?: boolean }) {
  const s = String(status || '').toLowerCase();
  if (s === 'sending') {
    return (
      <span className={statusClass(s)} title="Outbox: the invoice was saved and the customer e-mail is being sent">
        Sending
      </span>
    );
  }
  if (overdue && s === 'pending') return <span className="badge overdue" title="Pending and past the due date">Overdue</span>;
  return <span className={statusClass(status)}>{statusLabel(status)}</span>;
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
                          <Link href={agingHref(bucket, line.currency)}>
                            <span className="money">{money(cell.amount, line.currency)}</span>
                            <span className="sub">{cell.count} invoice{cell.count === 1 ? '' : 's'}</span>
                            <span className="visually-hidden">{bucket === 'not_due' ? ', pending, not yet due' : `, pending, ${AGING_LABELS[bucket]} overdue`}</span>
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
                <td data-label="Sending since"><time title={dateTime(row.sending_started_at)}>{shortDateTime(row.sending_started_at)}</time></td>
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
