// Small shared pieces of the Goods / Expenses pages (server components).

import Link from 'next/link';

import type { AccountingKindConfig } from '@/lib/accounting/kinds';
import { pageCount, pageItems } from '@/lib/accounting/paging';

/** Status badge plus Duplicate / Voided / No date markers of one record. */
export function RecordBadges({
  cfg,
  record,
  showVoided = true,
}: {
  cfg: AccountingKindConfig;
  record: Record<string, unknown>;
  showVoided?: boolean;
}) {
  const status = String(record.status || 'unknown');
  const flaggedDuplicate = cfg.hasIsDuplicate && record.is_duplicate === true && status !== 'duplicate';
  const voided = showVoided && record.voided_at !== null && record.voided_at !== undefined && record.voided_at !== '';
  const undated = !record.invoice_date;

  return (
    <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
      <span className={`badge ${status}`}>{status.replace('_', ' ')}</span>
      {flaggedDuplicate ? <span className="badge duplicate">Duplicate</span> : null}
      {voided ? (
        <span className="badge failed" title={record.void_reason ? `Void reason: ${String(record.void_reason)}` : undefined}>
          Voided
        </span>
      ) : null}
      {undated ? <span className="badge pending">No date</span> : null}
    </span>
  );
}

/** Warning panel: records without an invoice date, with a link to the needs-date queue. */
export function UndatedNotice({ cfg, count }: { cfg: AccountingKindConfig; count: number }) {
  if (count <= 0) return null;
  const noun = count === 1 ? cfg.labels.lower : cfg.labels.lowerPlural;
  return (
    <div
      className="panel"
      role="status"
      style={{ borderColor: 'var(--warn)', background: 'var(--warn-soft)', display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
    >
      <div>
        <strong>{`${count} ${noun} ${count === 1 ? 'has' : 'have'} no invoice date.`}</strong>{' '}
        <span className="muted">
          They are left out of reports and period totals until a date is set.
        </span>
      </div>
      <Link className="btn ghost small" href={`${cfg.listPath}?undated=1`}>
        Show records without a date
      </Link>
    </div>
  );
}

/** Numbered page links; the current page and disabled Previous/Next are spans, not links. */
export function Pagination({
  page,
  pageSize,
  total,
  href,
}: {
  page: number;
  pageSize: number;
  total: number;
  href: (page: number) => string;
}) {
  const pages = pageCount(total, pageSize);
  const first = total ? (page - 1) * pageSize + 1 : 0;
  const last = Math.min(total, page * pageSize);

  return (
    <nav className="pagination" aria-label="Pages" style={{ flexWrap: 'wrap', justifyContent: 'space-between' }}>
      <span>{total ? `Showing ${first}–${last} of ${total}` : 'No records'}</span>

      {pages > 1 ? (
        <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {page > 1 ? (
            <Link className="page-btn" href={href(page - 1)}>
              Previous
            </Link>
          ) : (
            <span className="page-btn disabled" aria-disabled="true">
              Previous
            </span>
          )}

          {pageItems(page, pages).map((item, index) =>
            item === 'gap' ? (
              <span key={`gap-${index}`} aria-hidden="true">
                …
              </span>
            ) : item === page ? (
              <span key={item} className="page-btn" aria-current="page" style={{ background: 'var(--brand-soft)', color: 'var(--brand-ink)' }}>
                {item}
              </span>
            ) : (
              <Link key={item} className="page-btn" href={href(item)} aria-label={`Page ${item}`}>
                {item}
              </Link>
            ),
          )}

          {page < pages ? (
            <Link className="page-btn" href={href(page + 1)}>
              Next
            </Link>
          ) : (
            <span className="page-btn disabled" aria-disabled="true">
              Next
            </span>
          )}
        </span>
      ) : null}
    </nav>
  );
}
