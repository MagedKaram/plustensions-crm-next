// Small shared pieces of the Goods / Expenses pages (server components).

import Link from 'next/link';

import { statusLabel } from '../invoices/ListPanels';
import { UI } from '../NavIcon';

import type { AccountingKindConfig } from '@/lib/accounting/kinds';
import { pageCount, pageItems } from '@/lib/accounting/paging';

/** Badge class of a stored record status (success, manual_review, duplicate, other). */
export function recordStatusClass(status: string): string {
  const s = status.toLowerCase().replace(/[^a-z_]/g, '');
  return `badge ${s || 'other'}`;
}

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
    <span className="pt-badges">
      {voided ? (
        <>
          <span className="badge voided" title={record.void_reason ? `Void reason: ${String(record.void_reason)}` : undefined}>
            Voided
          </span>
          {/* The stored status stays visible, in a neutral badge: a voided record never counts. */}
          <span className="badge other" title="Status of the record (it does not count while voided)">
            {statusLabel(status)}
          </span>
        </>
      ) : (
        <span className={recordStatusClass(status)}>{statusLabel(status)}</span>
      )}
      {flaggedDuplicate ? <span className="badge duplicate">Duplicate</span> : null}
      {undated ? <span className="badge pending">No date</span> : null}
    </span>
  );
}

/** Warning: records without an invoice date, with a link to the needs-date list. */
export function UndatedNotice({ cfg, count }: { cfg: AccountingKindConfig; count: number }) {
  if (count <= 0) return null;
  const noun = count === 1 ? cfg.labels.lower : cfg.labels.lowerPlural;
  return (
    <div className="alert warn pt-notice" role="status">
      {UI.alert}
      <div className="pt-notice-text">
        <strong>{`${count} ${noun} ${count === 1 ? 'has' : 'have'} no invoice date.`}</strong>{' '}
        They are left out of reports and quarter totals until a date is set.
      </div>
      <Link className="btn ghost small" href={`${cfg.listPath}?undated=1`}>
        Show them
      </Link>
    </div>
  );
}

/** First / previous / numbered window / next / last, like the invoice list. Unavailable steps are spans. */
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
  if (pages <= 1) return null;

  const step = (label: string, target: number, disabled: boolean, ariaLabel: string) =>
    disabled ? (
      <span className="page-btn disabled" aria-disabled="true">
        {label}
      </span>
    ) : (
      <Link className="page-btn" href={href(target)} aria-label={ariaLabel}>
        {label}
      </Link>
    );

  return (
    <nav className="pagination" aria-label="Pages">
      {step('First', 1, page <= 1, 'First page')}
      {step('Previous', page - 1, page <= 1, 'Previous page')}
      {pageItems(page, pages, 1).map((item, index) =>
        item === 'gap' ? (
          <span key={`gap-${index}`} className="pt-gap" aria-hidden="true">
            …
          </span>
        ) : item === page ? (
          <span key={item} className="page-btn" aria-current="page">
            {item}
          </span>
        ) : (
          <Link key={item} className="page-btn" href={href(item)} aria-label={`Page ${item}`}>
            {item}
          </Link>
        ),
      )}
      {step('Next', page + 1, page >= pages, 'Next page')}
      {step('Last', pages, page >= pages, 'Last page')}
      <span>{`Page ${page} of ${pages}`}</span>
    </nav>
  );
}

/** "Showing 1-50 of 120 goods invoices" (or nothing found). */
export function rangeText(page: number, pageSize: number, total: number, noun: string): string {
  if (!total) return `No ${noun}`;
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  return first === 1 && last === total ? `${total} ${noun}` : `${first}–${last} of ${total} ${noun}`;
}
