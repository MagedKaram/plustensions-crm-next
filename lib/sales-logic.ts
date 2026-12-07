// Sales analysis rules: reorder status, usual order gap, "stopped buying" a family, periods and the
// parsing of every query parameter of the sales pages. Pure (no DB), so it is unit-tested in
// tests/sales-*.test.ts and safe to import from server and client components.
//
// Dates are calendar days 'YYYY-MM-DD'. "today" is always passed in (todayIso(): Europe/Amsterdam),
// so the rules are deterministic in tests.

// ---------------------------------------------------------------------------------------------
// Rules (every factor lives here)
// ---------------------------------------------------------------------------------------------

export const REORDER_RULES = {
  /** Usual gap when a customer has fewer than minOrdersForMedian order days. */
  defaultGapDays: 45,
  /** The median gap is only trusted from this many distinct order days on. */
  minOrdersForMedian: 3,
  /** The usual gap is clamped to minGapDays..maxGapDays. */
  minGapDays: 14,
  maxGapDays: 120,
  /** "active" while days since the last order <= activeFactor x usual gap. */
  activeFactor: 1.25,
  /** "due" (time to reorder) while days since the last order <= dueFactor x usual gap. */
  dueFactor: 2,
  /** "lapsed" (stopped buying) up to this many days since the last order; "lost" after that. */
  lapsedMaxDays: 365,
} as const;

export const STOPPED_FAMILY_RULES = {
  /** A family counts as a habit when it was bought on at least this many orders. */
  minFamilyOrders: 2,
  /** Not bought in the last windowFactor x usual gap days, while the customer ordered within that window. */
  windowFactor: 2,
  /** Left out of at least this many of the customer's orders since it was last bought. */
  minMissedOrders: 2,
  /**
   * ...and leaving it out of that many orders in a row is unlikely at the customer's own rate for it:
   * (1 - share)^missed < maxMissChance, where share = orders with the family / all orders from its first
   * to its last purchase. Keeps a family bought only every 2nd or 3rd order from being flagged.
   */
  maxMissChance: 0.02,
} as const;

export type ReorderStatus = 'active' | 'due' | 'lapsed' | 'lost';

export const REORDER_STATUSES: readonly ReorderStatus[] = ['active', 'due', 'lapsed', 'lost'];

export const REORDER_STATUS_LABELS: Record<ReorderStatus, string> = {
  active: 'Active',
  due: 'Time to reorder',
  lapsed: 'Stopped buying',
  lost: 'Lost',
};

/** Order of the "status" sort: the customers to call first come first. */
export const REORDER_STATUS_PRIORITY: Record<ReorderStatus, number> = { due: 0, lapsed: 1, active: 2, lost: 3 };

// ---------------------------------------------------------------------------------------------
// Calendar days
// ---------------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar day 'YYYY-MM-DD'. */
export function isIsoDay(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = ISO_DAY.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

function dayMs(day: string): number {
  if (!isIsoDay(day)) throw new Error(`Invalid day: ${String(day)}`);
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((dayMs(to) - dayMs(from)) / DAY_MS);
}

export function addDays(day: string, days: number): string {
  return fromMs(dayMs(day) + days * DAY_MS);
}

/** The same day `months` later (or earlier); the day is clamped to the month's length (31 Mar - 1 = 28/29 Feb). */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number);
  dayMs(day);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12 + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromMs(Date.UTC(year, month, Math.min(d, last)));
}

/** 'YYYY-MM' keys from `fromMonth` to `toMonth` inclusive (both 'YYYY-MM'); empty when from > to. */
export function monthKeys(fromMonth: string, toMonth: string): string[] {
  const parse = (key: string) => {
    const m = /^(\d{4})-(\d{2})$/.exec(key);
    if (!m) throw new Error(`Invalid month: ${key}`);
    return Number(m[1]) * 12 + Number(m[2]) - 1;
  };
  const keys: string[] = [];
  for (let i = parse(fromMonth); i <= parse(toMonth); i += 1) {
    keys.push(`${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
  }
  return keys;
}

/** Distinct valid days, oldest first. */
export function distinctDays(days: readonly unknown[]): string[] {
  return [...new Set(days.filter(isIsoDay))].sort();
}

// ---------------------------------------------------------------------------------------------
// Reorder status
// ---------------------------------------------------------------------------------------------

/** Median of the gaps (days) between consecutive distinct order days; null with fewer than 2 days. */
export function medianGapDays(days: readonly string[]): number | null {
  const sorted = distinctDays(days);
  if (sorted.length < 2) return null;
  const gaps = sorted.slice(1).map((day, i) => daysBetween(sorted[i], day)).sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
}

export function clampGap(days: number): number {
  return Math.min(REORDER_RULES.maxGapDays, Math.max(REORDER_RULES.minGapDays, days));
}

/** The customer's usual gap: the median gap from minOrdersForMedian order days on, else the default; clamped, whole days. */
export function usualGapDays(days: readonly string[]): number {
  const sorted = distinctDays(days);
  const median = sorted.length >= REORDER_RULES.minOrdersForMedian ? medianGapDays(sorted) : null;
  return Math.round(clampGap(median ?? REORDER_RULES.defaultGapDays));
}

/** Status from the days since the last order and the usual gap. */
export function reorderStatus(daysSinceLast: number, usualGap: number): ReorderStatus {
  if (daysSinceLast <= REORDER_RULES.activeFactor * usualGap) return 'active';
  if (daysSinceLast <= REORDER_RULES.dueFactor * usualGap) return 'due';
  if (daysSinceLast <= REORDER_RULES.lapsedMaxDays) return 'lapsed';
  return 'lost';
}

export type CustomerReorder = {
  firstOrder: string;
  lastOrder: string;
  /** Distinct order days. */
  orders: number;
  usualGapDays: number;
  /** Days from the last order to today (0 when the last order is today or later). */
  daysSinceLast: number;
  status: ReorderStatus;
  /** The day the next order is expected (last order + usual gap). */
  expectedNext: string;
};

/** Reorder facts of one customer from its invoice days; null when there is no valid day. */
export function customerReorder(days: readonly unknown[], today: string): CustomerReorder | null {
  const sorted = distinctDays(days);
  if (!sorted.length) return null;
  const lastOrder = sorted[sorted.length - 1];
  const gap = usualGapDays(sorted);
  const daysSinceLast = Math.max(0, daysBetween(lastOrder, today));
  return {
    firstOrder: sorted[0],
    lastOrder,
    orders: sorted.length,
    usualGapDays: gap,
    daysSinceLast,
    status: reorderStatus(daysSinceLast, gap),
    expectedNext: addDays(lastOrder, gap),
  };
}

export type FamilyHabit = {
  /** Distinct days the customer bought the family. */
  familyOrders: number;
  /** The customer's order days from the first to the last day it bought the family (inclusive). */
  habitOrders: number;
  /** The customer's order days after the last day it bought the family. */
  missedOrders: number;
};

/**
 * How one customer buys one family, from the days it bought the family and all its order days
 * (distinct days; a family day missing from `customerDays` still counts as an order day).
 */
export function familyHabit(familyDays: readonly unknown[], customerDays: readonly unknown[]): FamilyHabit {
  const fam = distinctDays(familyDays);
  if (!fam.length) return { familyOrders: 0, habitOrders: 0, missedOrders: 0 };
  const first = fam[0];
  const last = fam[fam.length - 1];
  const orders = distinctDays([...customerDays, ...fam]);
  return {
    familyOrders: fam.length,
    habitOrders: orders.filter((day) => day >= first && day <= last).length,
    missedOrders: orders.filter((day) => day > last).length,
  };
}

/**
 * "Stopped buying" one family: bought on minFamilyOrders or more orders; not bought in the last
 * windowFactor x usual gap days while the customer did order something within that window; left out
 * of the last minMissedOrders or more orders, which is unlikely by chance at the customer's own rate
 * for the family (see STOPPED_FAMILY_RULES.maxMissChance). Days are distinct 'YYYY-MM-DD' (quantity > 0).
 */
export function stoppedBuyingFamily(input: {
  familyDays: readonly unknown[];
  customerDays: readonly unknown[];
  usualGapDays: number;
  today: string;
}): boolean {
  const rules = STOPPED_FAMILY_RULES;
  const fam = distinctDays(input.familyDays);
  const orders = distinctDays([...input.customerDays, ...fam]);
  if (fam.length < rules.minFamilyOrders) return false;
  const window = rules.windowFactor * input.usualGapDays;
  if (daysBetween(fam[fam.length - 1], input.today) <= window) return false;
  if (daysBetween(orders[orders.length - 1], input.today) > window) return false;
  const habit = familyHabit(fam, orders);
  if (habit.missedOrders < rules.minMissedOrders) return false;
  const share = habit.familyOrders / habit.habitOrders;
  return (1 - share) ** habit.missedOrders < rules.maxMissChance;
}

/** Change from the previous period as a fraction (0.25 = +25 %); null when the previous period had no revenue. */
export function trendRatio(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return (current - previous) / previous;
}

/** Rounds money to cents (avoids float noise such as 0.30000000000000004). */
export function cents(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

// ---------------------------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------------------------

export type SalesPeriod = '3m' | '6m' | '12m' | 'all';
export const SALES_PERIODS: readonly SalesPeriod[] = ['3m', '6m', '12m', 'all'];
export const DEFAULT_SALES_PERIOD: SalesPeriod = '12m';
export const SALES_PERIOD_LABELS: Record<SalesPeriod, string> = {
  '3m': 'Last 3 months',
  '6m': 'Last 6 months',
  '12m': 'Last 12 months',
  all: 'All time',
};
const PERIOD_MONTHS: Record<Exclude<SalesPeriod, 'all'>, number> = { '3m': 3, '6m': 6, '12m': 12 };

export type SalesRange = {
  period: SalesPeriod;
  /** First day in the period (inclusive); null for all time. */
  from: string | null;
  /** Day after today (exclusive). */
  to: string;
  /** The previous period of the same length, [prevFrom, prevTo); null for all time. */
  prevFrom: string | null;
  prevTo: string | null;
  /** First day of the monthly chart: the first of the month (months - 1) months back; null for all time. */
  chartFrom: string | null;
};

/**
 * The rolling period ending today: '12m' on 2026-12-07 is 2025-12-08 .. 2026-12-07, and the previous
 * period is 2024-12-08 .. 2025-12-07. The monthly chart shows whole calendar months instead
 * (Jan .. Dec 2026 for '12m'), the current month being partial.
 */
export function salesRange(period: SalesPeriod, today: string): SalesRange {
  const to = addDays(today, 1);
  if (period === 'all') return { period, from: null, to, prevFrom: null, prevTo: null, chartFrom: null };
  const months = PERIOD_MONTHS[period];
  const from = addDays(addMonths(today, -months), 1);
  return {
    period,
    from,
    to,
    prevFrom: addDays(addMonths(today, -2 * months), 1),
    prevTo: from,
    chartFrom: addMonths(`${today.slice(0, 7)}-01`, -(months - 1)),
  };
}

// ---------------------------------------------------------------------------------------------
// Query parameters (every value from the URL goes through one of these)
// ---------------------------------------------------------------------------------------------

type Param = string | string[] | undefined | null | unknown;

function paramText(value: Param): string {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first.trim() : '';
}

export function parseSalesPeriod(value: Param): SalesPeriod {
  const text = paramText(value).toLowerCase();
  return (SALES_PERIODS as readonly string[]).includes(text) ? (text as SalesPeriod) : DEFAULT_SALES_PERIOD;
}

export type StatusFilter = ReorderStatus | 'all';
export function parseStatusFilter(value: Param): StatusFilter {
  const text = paramText(value).toLowerCase();
  return (REORDER_STATUSES as readonly string[]).includes(text) ? (text as ReorderStatus) : 'all';
}

export type SortDir = 'asc' | 'desc';

export type CustomerSortKey = 'status' | 'name' | 'last' | 'orders' | 'gap' | 'revenue' | 'change';
export const CUSTOMER_SORTS: Record<CustomerSortKey, { label: string; firstDir: SortDir }> = {
  status: { label: 'Status', firstDir: 'asc' },
  name: { label: 'Customer', firstDir: 'asc' },
  last: { label: 'Last order', firstDir: 'desc' },
  orders: { label: 'Orders', firstDir: 'desc' },
  gap: { label: 'Usual gap', firstDir: 'asc' },
  revenue: { label: 'Revenue', firstDir: 'desc' },
  change: { label: 'Change', firstDir: 'asc' },
};

export type ProductSortKey = 'revenue' | 'units' | 'customers' | 'last' | 'trend' | 'name';
export const PRODUCT_SORTS: Record<ProductSortKey, { label: string; firstDir: SortDir }> = {
  revenue: { label: 'Revenue', firstDir: 'desc' },
  units: { label: 'Units', firstDir: 'desc' },
  customers: { label: 'Customers', firstDir: 'desc' },
  last: { label: 'Last sold', firstDir: 'desc' },
  trend: { label: 'Trend', firstDir: 'desc' },
  name: { label: 'Name', firstDir: 'asc' },
};

function parseKey<K extends string>(value: Param, table: Record<K, unknown>, fallback: K): K {
  const text = paramText(value).toLowerCase();
  return Object.prototype.hasOwnProperty.call(table, text) ? (text as K) : fallback;
}

export function parseCustomerSort(value: Param): CustomerSortKey {
  return parseKey(value, CUSTOMER_SORTS, 'status');
}

export function parseProductSort(value: Param): ProductSortKey {
  return parseKey(value, PRODUCT_SORTS, 'revenue');
}

/** 'asc' / 'desc', else the sort's first direction. */
export function parseSortDir(value: Param, firstDir: SortDir): SortDir {
  const text = paramText(value).toLowerCase();
  return text === 'asc' || text === 'desc' ? text : firstDir;
}

/** A product id: a positive safe integer, else null. */
export function parseProductId(value: Param): number | null {
  const text = paramText(value);
  if (!/^\d{1,15}$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export const MAX_FAMILY_LENGTH = 200;
export const MAX_CUSTOMER_KEY_LENGTH = 300;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** A family name exactly as stored (only trimmed), or null when empty, too long or with control characters. */
export function parseFamily(value: Param): string | null {
  const text = paramText(value);
  if (!text || text.length > MAX_FAMILY_LENGTH || CONTROL_CHARS.test(text)) return null;
  return text;
}

/** A customer key (code, name or CRM key), trimmed; null when empty, too long or with control characters. */
export function parseCustomerKey(value: Param): string | null {
  const text = paramText(value);
  if (!text || text.length > MAX_CUSTOMER_KEY_LENGTH || CONTROL_CHARS.test(text)) return null;
  return text;
}

/** Customer name as used for grouping: lower-case, trimmed, inner whitespace collapsed (same as SALES_NAME_SQL). */
export function normalizeCustomerName(name: string | null | undefined): string {
  return String(name ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

// ---------------------------------------------------------------------------------------------
// Sorting and filtering in memory (no input ever reaches SQL text)
// ---------------------------------------------------------------------------------------------

export type SortableCustomer = {
  name: string;
  status: ReorderStatus;
  lastOrder: string;
  orders: number;
  usualGapDays: number;
  daysSinceLast: number;
  revenue: number;
  previousRevenue: number;
};

const byText = (a: string, b: string) => a.localeCompare(b, 'nl', { sensitivity: 'base' });

/** Sorted copy. Ties fall back to revenue (high first), then name. */
export function sortCustomers<T extends SortableCustomer>(rows: readonly T[], sort: CustomerSortKey, dir: SortDir): T[] {
  const sign = dir === 'asc' ? 1 : -1;
  const primary = (a: T, b: T): number => {
    switch (sort) {
      case 'status':
        return (
          REORDER_STATUS_PRIORITY[a.status] - REORDER_STATUS_PRIORITY[b.status] ||
          // within a status: the longest overdue relative to the usual gap first
          b.daysSinceLast / b.usualGapDays - a.daysSinceLast / a.usualGapDays
        );
      case 'name':
        return byText(a.name, b.name);
      case 'last':
        return a.lastOrder.localeCompare(b.lastOrder);
      case 'orders':
        return a.orders - b.orders;
      case 'gap':
        return a.usualGapDays - b.usualGapDays;
      case 'revenue':
        return a.revenue - b.revenue;
      case 'change':
        return a.revenue - a.previousRevenue - (b.revenue - b.previousRevenue);
      default: {
        const unknown: never = sort;
        throw new Error(`Unknown sort: ${String(unknown)}`);
      }
    }
  };
  return [...rows].sort((a, b) => sign * primary(a, b) || b.revenue - a.revenue || byText(a.name, b.name));
}

export function filterByStatus<T extends { status: ReorderStatus }>(rows: readonly T[], filter: StatusFilter): T[] {
  return filter === 'all' ? [...rows] : rows.filter((row) => row.status === filter);
}

export function countByStatus(rows: ReadonlyArray<{ status: ReorderStatus }>): Record<ReorderStatus, number> {
  const counts: Record<ReorderStatus, number> = { active: 0, due: 0, lapsed: 0, lost: 0 };
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

export type SortableProduct = {
  name: string;
  revenue: number;
  units: number;
  customers: number;
  lastSold: string | null;
  trend: number | null;
};

/** Sorted copy. A missing trend or last-sold day always goes last. Ties: revenue (high first), then name. */
export function sortProducts<T extends SortableProduct>(rows: readonly T[], sort: ProductSortKey, dir: SortDir): T[] {
  const sign = dir === 'asc' ? 1 : -1;
  const nullable = (a: number | string | null, b: number | string | null, cmp: () => number) => {
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return sign * cmp();
  };
  const primary = (a: T, b: T): number => {
    switch (sort) {
      case 'revenue':
        return sign * (a.revenue - b.revenue);
      case 'units':
        return sign * (a.units - b.units);
      case 'customers':
        return sign * (a.customers - b.customers);
      case 'last':
        return nullable(a.lastSold, b.lastSold, () => String(a.lastSold).localeCompare(String(b.lastSold)));
      case 'trend':
        return nullable(a.trend, b.trend, () => Number(a.trend) - Number(b.trend));
      case 'name':
        return sign * byText(a.name, b.name);
      default: {
        const unknown: never = sort;
        throw new Error(`Unknown sort: ${String(unknown)}`);
      }
    }
  };
  return [...rows].sort((a, b) => primary(a, b) || b.revenue - a.revenue || byText(a.name, b.name));
}
