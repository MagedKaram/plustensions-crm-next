// Pure text helpers of the sales pages (no JSX, so unit tests can import them).

import { DEFAULT_SALES_PERIOD } from '@/lib/sales-logic';

export function daysAgo(days: number): string {
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return `${days} days ago`;
}

/** "Every 5 weeks" style text for a usual gap in days. */
export function gapText(days: number): string {
  if (days < 21) return `Every ${days} days`;
  if (days < 63) return `Every ${Math.round(days / 7)} weeks`;
  return `Every ${Math.round(days / 30.4)} months`;
}

/**
 * Link to the page of one product family. The family name goes in the query string (encoded), never
 * in the path: names can contain "/" (e.g. "MOOD COLOR CREAM 7/0 OUD MODEL"). The period is kept
 * unless it is the default.
 */
export function familyHref(family: string, period?: string | null, defaultPeriod: string = DEFAULT_SALES_PERIOD): string {
  return `/sales/products/family${salesQuery({ name: family, period }, { period: defaultPeriod })}`;
}

/** Text compared by the product search: lower case, inner whitespace collapsed. */
export function searchText(value: string | null | undefined): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Query string for the sales pages: leaves out default values. */
export function salesQuery(values: Record<string, string | null | undefined>, defaults: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value && value !== defaults[key]) params.set(key, value);
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}
