// Numbers behind the charts on the invoice page: each month split into paid / open / overdue / other, the
// customers who owe the most, and what came in this month. Status 'sending' is never counted, and
// money is always kept per currency (never added across currencies).

import { query } from './db';
import { compareCurrency, CURRENCY_SQL, COUNTED_SQL, invoicePhase3Columns } from './invoice-list';
import { normalizeCurrency } from './format';
import { CRM_TIME_ZONE, daysOverdueExpression, invoiceDateExpression, invoiceOptionalColumns, overdueExpression } from './schema';

/** `other`: counted invoices that are neither paid nor pending (failed, manual_review, ...). */
export type MonthSplit = { monthKey: string; currency: string; paid: number; open: number; overdue: number; other: number; count: number };

const n = (v: unknown) => Math.round((Number(v || 0) || 0) * 100) / 100;

/** This month and the five before it, per currency: what was invoiced, split by where it stands now. */
export async function getMonthlySplit(): Promise<MonthSplit[]> {
  const columns = await invoiceOptionalColumns();
  if (!columns.sentAt && !columns.invoiceDate && !columns.createdAt) return [];
  const local = `(${invoiceDateExpression(columns)})::timestamptz AT TIME ZONE '${CRM_TIME_ZONE}'`;
  const month = `date_trunc('month', ${local})`;
  const overdue = overdueExpression(columns);
  const rows = await query<{ month_key: string; currency: string; paid: string; open: string; overdue: string; other: string; count: string }>(`
    SELECT to_char(${month}, 'YYYY-MM') AS month_key, ${CURRENCY_SQL} AS currency,
      COALESCE(SUM(total) FILTER (WHERE status = 'paid'), 0) AS paid,
      COALESCE(SUM(total) FILTER (WHERE status = 'pending' AND NOT ${overdue}), 0) AS open,
      COALESCE(SUM(total) FILTER (WHERE ${overdue}), 0) AS overdue,
      COALESCE(SUM(total) FILTER (WHERE status IS NULL OR status NOT IN ('paid', 'pending')), 0) AS other,
      COUNT(*) AS count
    FROM invoices
    WHERE ${COUNTED_SQL}
      AND ${local} >= date_trunc('month', now() AT TIME ZONE '${CRM_TIME_ZONE}') - interval '5 months'
    GROUP BY 1, 2
  `);
  return rows.map((r) => ({
    monthKey: r.month_key,
    currency: normalizeCurrency(r.currency),
    paid: n(r.paid),
    open: n(r.open),
    overdue: n(r.overdue),
    other: n(r.other),
    count: Number(r.count || 0) || 0,
  }));
}

export type OwingCustomer = {
  key: string;
  customer_code: string | null;
  customer_name: string | null;
  customer_email: string | null;
  currency: string;
  overdue: number;
  open: number;
  count: number;
  maxDaysOverdue: number;
};

/** Customers with the most money still open (pending), per currency, overdue first. */
export async function getTopOwing(limit = 30): Promise<OwingCustomer[]> {
  const columns = await invoiceOptionalColumns();
  const overdue = overdueExpression(columns);
  const days = daysOverdueExpression(columns);
  const key = `COALESCE(NULLIF(btrim(customer_code), ''), NULLIF(lower(btrim(customer_email)), ''), NULLIF(btrim(customer_name), ''), invoice_number)`;
  const rows = await query<{
    key: string; customer_code: string | null; customer_name: string | null; customer_email: string | null; currency: string;
    overdue: string; open: string; count: string; max_days: string;
  }>(`
    SELECT ${key} AS key, MAX(customer_code) AS customer_code, MAX(customer_name) AS customer_name, MAX(customer_email) AS customer_email,
      ${CURRENCY_SQL} AS currency,
      COALESCE(SUM(total) FILTER (WHERE ${overdue}), 0) AS overdue,
      COALESCE(SUM(total) FILTER (WHERE NOT ${overdue}), 0) AS open,
      COUNT(*) AS count, MAX(${days}) AS max_days
    FROM invoices
    WHERE status = 'pending'
    GROUP BY 1, 5
    ORDER BY SUM(total) FILTER (WHERE ${overdue}) DESC NULLS LAST, SUM(total) DESC NULLS LAST
    LIMIT $1
  `, [limit]);
  return rows.map((r) => ({
    key: r.key,
    customer_code: r.customer_code,
    customer_name: r.customer_name,
    customer_email: r.customer_email,
    currency: normalizeCurrency(r.currency),
    overdue: n(r.overdue),
    open: n(r.open),
    count: Number(r.count || 0) || 0,
    maxDaysOverdue: Number(r.max_days || 0) || 0,
  }));
}

export type Received = { currency: string; amount: number; count: number };
export type ReceivedSummary = { available: boolean; thisMonth: Received[] };

/**
 * Paid invoices whose payment date (paid_at, migration 002) is in the current Amsterdam month.
 * available=false when the column does not exist yet.
 */
export async function getReceivedThisMonth(): Promise<ReceivedSummary> {
  const phase3 = await invoicePhase3Columns();
  if (!phase3.paidAt) return { available: false, thisMonth: [] };
  const rows = await query<{ currency: string; amount: string; count: string }>(`
    SELECT ${CURRENCY_SQL} AS currency, COALESCE(SUM(total), 0) AS amount, COUNT(*) AS count
    FROM invoices
    WHERE status = 'paid' AND paid_at IS NOT NULL
      AND date_trunc('month', paid_at AT TIME ZONE '${CRM_TIME_ZONE}') = date_trunc('month', now() AT TIME ZONE '${CRM_TIME_ZONE}')
    GROUP BY 1
  `);
  return {
    available: true,
    thisMonth: rows
      .map((r) => ({ currency: normalizeCurrency(r.currency), amount: n(r.amount), count: Number(r.count || 0) || 0 }))
      .sort((a, b) => compareCurrency(a.currency, b.currency)),
  };
}

/** 'YYYY-MM' keys of this month and the `count - 1` months before it (Amsterdam calendar), oldest first. */
export function lastMonthKeys(today: string, count = 6): string[] {
  const [y, m] = today.split('-').map(Number);
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'Mar' for '2026-03'; 'Jan 27' when the year differs from `thisYear`. */
export function monthLabel(key: string, thisYear?: number): string {
  const [y, m] = key.split('-').map(Number);
  const name = MONTHS[(m || 1) - 1] || key;
  return thisYear && y !== thisYear ? `${name} ${String(y).slice(2)}` : name;
}

/** The currency with the most money in a list of per-currency amounts (EUR on a tie or when empty). */
export function mainCurrency(amounts: Array<{ currency: string; amount: number }>): string {
  let best = { currency: 'EUR', amount: -1 };
  for (const a of amounts) if (a.amount > best.amount || (a.amount === best.amount && compareCurrency(a.currency, best.currency) < 0)) best = a;
  return best.currency;
}
