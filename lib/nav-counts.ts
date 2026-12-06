// Small numbers next to sidebar items: overdue customer invoices and invoices that need a call
// (all reminders sent, not yet handed to the accountant). One cheap query, cached for 30 seconds per
// process so a page view does not add a query each time. Failures show no counts (never an error page).

import { query } from './db';
import { can, type Role } from './permissions';
import { invoiceOptionalColumns, maxCustomerReminders, noEmailExpression, overdueExpression } from './schema';
import type { NavCountKey } from './nav';

export type NavCounts = Partial<Record<NavCountKey, number>>;

const TTL_MS = 30 * 1000;
let cached: { at: number; value: Promise<NavCounts> } | null = null;

async function loadCounts(): Promise<NavCounts> {
  const columns = await invoiceOptionalColumns();
  const handoff = columns.accountantHandoffAt ? 'accountant_handoff_at IS NULL' : 'true';
  const rows = await query<{ overdue: string; needs_call: string }>(
    `SELECT
       COUNT(*) FILTER (WHERE ${overdueExpression(columns)}) AS overdue,
       COUNT(*) FILTER (WHERE lower(COALESCE(status, '')) = 'pending' AND COALESCE(reminder_count, 0) >= $1
                          AND NOT ${noEmailExpression(columns)} AND ${handoff}) AS needs_call
     FROM invoices
     WHERE status = 'pending'`,
    [maxCustomerReminders()],
  );
  const row = rows[0];
  return { overdue: Number(row?.overdue || 0), needsCall: Number(row?.needs_call || 0) };
}

/** Counts the role may see (invoice counts need invoices.view / accountant.view). */
export async function getNavCounts(role: Role, now = Date.now()): Promise<NavCounts> {
  if (!can(role, 'invoices.view') && !can(role, 'accountant.view')) return {};
  if (!cached || now - cached.at >= TTL_MS) {
    const value = loadCounts();
    cached = { at: now, value };
    value.catch(() => {
      if (cached?.value === value) cached = null;
    });
  }
  try {
    const counts = await cached.value;
    return {
      overdue: can(role, 'invoices.view') ? counts.overdue : undefined,
      needsCall: can(role, 'accountant.view') ? counts.needsCall : undefined,
    };
  } catch {
    return {};
  }
}
