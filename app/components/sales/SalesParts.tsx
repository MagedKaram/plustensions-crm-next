// Small server components shared by the sales pages (/sales, /sales/customers, /sales/products) and
// the "What they buy" section of a customer page. Money is EUR excl. VAT.

import Link from 'next/link';
import type { ReactNode } from 'react';
import { money } from '@/lib/format';
export { daysAgo, familyHref, gapText, salesQuery } from './format';
import {
  REORDER_STATUS_LABELS,
  SALES_PERIOD_LABELS,
  SALES_PERIODS,
  type ReorderStatus,
  type SalesPeriod,
} from '@/lib/sales-logic';

/** Sales numbers are always EUR excl. VAT. */
export const SALES_CURRENCY = 'EUR';
export const salesMoney = (value: number) => money(value, SALES_CURRENCY);

/** Short period names for the period picker. */
export const PERIOD_SHORT: Record<SalesPeriod, string> = { '3m': '3 months', '6m': '6 months', '12m': '12 months', all: 'All time' };

/**
 * Reorder status badge (always a word, never colour alone). Active = green, time to reorder = amber,
 * stopped buying = a crimson outline (the one red, kept light), lost = grey.
 */
export function ReorderBadge({ status }: { status: ReorderStatus }) {
  return <span className={`badge sl-status is-${status}`}>{REORDER_STATUS_LABELS[status]}</span>;
}

/** Period picker: links that keep the other query parameters of the page. */
export function PeriodTabs({ period, hrefFor, label = 'Period' }: { period: SalesPeriod; hrefFor: (p: SalesPeriod) => string; label?: string }) {
  return (
    <nav className="tabs sl-periods" aria-label={label}>
      {SALES_PERIODS.map((p) => (
        <Link key={p} className="tab" href={hrefFor(p)} aria-current={p === period ? 'page' : undefined} title={SALES_PERIOD_LABELS[p]}>
          {PERIOD_SHORT[p]}
        </Link>
      ))}
    </nav>
  );
}

const pctFormat = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

/** "+12%" / "-8%" chip against the previous period. A drop is amber (not red); no chip without a previous period. */
export function TrendChip({ trend, title }: { trend: number | null; title?: string }) {
  if (trend === null || !Number.isFinite(trend)) return null;
  const rounded = Math.round(trend * 100);
  const tone = rounded > 0 ? 'up-good' : rounded < 0 ? 'sl-down' : 'flat';
  const text = rounded === 0 ? '0%' : `${rounded > 0 ? '+' : '−'}${pctFormat.format(Math.abs(rounded))}%`;
  return (
    <span className={`delta ${tone}`} title={title}>
      {rounded ? <span className="sl-arrow" aria-hidden="true">{rounded > 0 ? '▲' : '▼'}</span> : null}
      {text}
    </span>
  );
}

/** Shown when there are no sales lines yet (or the sales tables are not there). */
export function NoSalesData({ children }: { children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>No sales data yet</strong>
      {children ?? 'Sales appear here once the product lines of the invoices have been read.'}
    </div>
  );
}
