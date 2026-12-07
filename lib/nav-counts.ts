// Small numbers next to sidebar items: overdue customer invoices, invoices that need a call (all reminders
// sent, not yet handed to the accountant) and the salons on today's call list. The invoice counts are cached
// for 30 seconds per process, the Today count for 3 minutes (the /today page and every logged call refresh
// it). Failures show no counts (never an error page), and a slow Today count never holds up a page.

import { query } from './db';
import { todayIso } from './format';
import { can, type Role } from './permissions';
import { invoiceOptionalColumns, maxCustomerReminders, noEmailExpression, overdueExpression } from './schema';
import { countTodayTasks } from './today';
import type { NavCountKey } from './nav';

export type NavCounts = Partial<Record<NavCountKey, number>>;

const TTL_MS = 30 * 1000;
/** The Today count is heavier (the whole ranking) and is refreshed by the page and by every logged call. */
export const TODAY_TTL_MS = 3 * 60 * 1000;
/** A page waits at most this long for a Today count that is not cached yet; the badge is left out after that. */
export const TODAY_WAIT_MS = 1500;
let cached: { at: number; value: Promise<NavCounts> } | null = null;
/** The Today count, per calendar day (a new day is a new list). */
let todayCached: { at: number; day: string; value: Promise<number> } | null = null;
/** Bumped by forgetTodayCount: a count computed before a call was logged must not be remembered after it. */
let todayGeneration = 0;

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

async function invoiceCounts(role: Role, now: number): Promise<NavCounts> {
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

async function todayCount(role: Role, now: number): Promise<number | undefined> {
  if (!can(role, 'sales.view')) return undefined;
  const day = todayIso(new Date(now));
  if (!todayCached || todayCached.day !== day || now - todayCached.at >= TODAY_TTL_MS) {
    const value = countTodayTasks(day);
    todayCached = { at: now, day, value };
    value.catch(() => {
      if (todayCached?.value === value) todayCached = null;
    });
  }
  // The count keeps running into the cache when the page stops waiting for it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), TODAY_WAIT_MS);
  });
  try {
    return await Promise.race([todayCached.value, timeout]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** Counts the role may see (invoice counts need invoices.view / accountant.view, Today needs sales.view). */
export async function getNavCounts(role: Role, now = Date.now()): Promise<NavCounts> {
  const [invoices, today] = await Promise.all([invoiceCounts(role, now), todayCount(role, now)]);
  return today === undefined ? invoices : { ...invoices, today };
}

/** Take this before computing a Today list whose count will be passed to rememberTodayCount. */
export function todayCountGeneration(): number {
  return todayGeneration;
}

/**
 * The /today page already counted its list: keep that number for the badge, so the page does not run the
 * same queries twice and the badge matches the list right after a call is logged. `generation` is
 * todayCountGeneration() from before the list was computed: when a call was logged or undone since then,
 * the count may be stale and is not kept.
 */
export function rememberTodayCount(day: string, count: number, generation: number, now = Date.now()): void {
  if (generation !== todayGeneration) return;
  todayCached = { at: now, day, value: Promise.resolve(count) };
}

/** Drops the cached Today count (after a call is logged or undone). */
export function forgetTodayCount(): void {
  todayGeneration += 1;
  todayCached = null;
}
