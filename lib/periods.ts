// Accounting period locks (quarters). A locked quarter can no longer be edited, voided, restored
// or deleted in the CRM: every write path calls assertDatesUnlocked() with the record's
// invoice_date (and the new date when it changes) before it writes.
//
// Table accounting_period_locks (migration 002) in the main CRM database (DATABASE_URL). Before the
// migration the table is missing: every period counts as open and the /periods page hides its
// lock controls.

import { recordAudit, isMissingTableError } from './audit';
import { query } from './db';
import { UserFacingError } from './errors';
import { todayIso } from './format';

export const PERIOD_PATTERN = /^(\d{4})-Q([1-4])$/;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** '2026-Q3' for a date ('YYYY-MM-DD...' text or a Date, local parts), null when there is none. */
export function quarterOf(date: unknown): string | null {
  if (date === null || date === undefined || date === '') return null;
  let year: number;
  let month: number;
  if (date instanceof Date) {
    if (Number.isNaN(date.getTime())) return null;
    year = date.getFullYear();
    month = date.getMonth() + 1;
  } else {
    const m = /^(\d{4})-(\d{2})/.exec(String(date));
    if (!m) return null;
    year = Number(m[1]);
    month = Number(m[2]);
  }
  if (month < 1 || month > 12) return null;
  return `${year}-Q${Math.floor((month - 1) / 3) + 1}`;
}

export function isPeriod(value: unknown): value is string {
  return typeof value === 'string' && PERIOD_PATTERN.test(value);
}

/** Half-open date range of a quarter: { from: '2026-07-01', to: '2026-10-01' }. */
export function quarterRange(period: string): { from: string; to: string } {
  const m = PERIOD_PATTERN.exec(period);
  if (!m) throw new UserFacingError('Unknown period. Use the form 2026-Q3.');
  const year = Number(m[1]);
  const q = Number(m[2]);
  const startMonth = (q - 1) * 3 + 1;
  const to = q === 4 ? `${year + 1}-01-01` : `${year}-${pad2(startMonth + 3)}-01`;
  return { from: `${year}-${pad2(startMonth)}-01`, to };
}

/** The `count` most recent quarters up to the one containing `today`, newest first. */
export function recentQuarters(count: number, today: string = todayIso()): string[] {
  const current = quarterOf(today);
  if (!current) return [];
  const m = PERIOD_PATTERN.exec(current)!;
  let index = Number(m[1]) * 4 + (Number(m[2]) - 1);
  const result: string[] = [];
  for (let i = 0; i < count; i++, index--) {
    result.push(`${Math.floor(index / 4)}-Q${(index % 4) + 1}`);
  }
  return result;
}

/** True when `period` is after the quarter containing `today` (such a quarter cannot be locked). */
export function isFuturePeriod(period: string, today: string = todayIso()): boolean {
  const current = quarterOf(today);
  return Boolean(current && period > current);
}

/**
 * The locked quarters among the given dates (a record's old and new invoice_date), sorted and
 * unique. Dates without a quarter (no invoice date) never hit a lock.
 */
export function lockedPeriodsAmong(dates: readonly unknown[], locked: ReadonlySet<string>): string[] {
  const hits = new Set<string>();
  for (const date of dates) {
    const period = quarterOf(date);
    if (period && locked.has(period)) hits.add(period);
  }
  return [...hits].sort();
}

/** Message for a refused write in locked periods. */
export function lockedMessage(periods: readonly string[]): string {
  const list = periods.join(', ');
  return periods.length === 1
    ? `The period ${list} is locked. Ask someone who can unlock periods to unlock it on the Periods page first.`
    : `The periods ${list} are locked. Ask someone who can unlock periods to unlock them on the Periods page first.`;
}

export type PeriodLock = {
  period: string;
  locked_at: Date | string;
  locked_by: string | null;
  note: string | null;
};

export type PeriodLockState = {
  /** false before migration 002 (no accounting_period_locks table): nothing is locked. */
  available: boolean;
  locks: PeriodLock[];
};

/** Every lock (newest period first). */
export async function listPeriodLocks(): Promise<PeriodLockState> {
  try {
    const locks = await query<PeriodLock>(
      `SELECT period, locked_at, locked_by, note FROM accounting_period_locks ORDER BY period DESC`,
    );
    return { available: true, locks };
  } catch (error) {
    if (isMissingTableError(error)) return { available: false, locks: [] };
    throw error;
  }
}

/** Is this quarter locked? (false when the lock table does not exist yet) */
export async function isLocked(period: string): Promise<boolean> {
  if (!isPeriod(period)) return false;
  try {
    const rows = await query<{ period: string }>(
      `SELECT period FROM accounting_period_locks WHERE period = $1`,
      [period],
    );
    return rows.length > 0;
  } catch (error) {
    if (isMissingTableError(error)) return false;
    throw error;
  }
}

/**
 * Throws UserFacingError(409) when any of the dates falls in a locked quarter. Fails closed: if the
 * lock table cannot be read for another reason, the error propagates and nothing is written.
 */
export async function assertDatesUnlocked(dates: readonly unknown[]): Promise<void> {
  const periods = [...new Set(dates.map(quarterOf).filter((p): p is string => p !== null))];
  if (!periods.length) return;

  let rows: Array<{ period: string }>;
  try {
    rows = await query<{ period: string }>(
      `SELECT period FROM accounting_period_locks WHERE period = ANY($1::text[])`,
      [periods],
    );
  } catch (error) {
    if (isMissingTableError(error)) return;
    throw error;
  }

  const locked = lockedPeriodsAmong(dates, new Set(rows.map((row) => row.period)));
  if (locked.length) throw new UserFacingError(lockedMessage(locked), 409);
}

function missingTable(): UserFacingError {
  return new UserFacingError(
    'Period locks need database migration 002 (table accounting_period_locks). Apply it first.',
    409,
  );
}

/** Locks a quarter (audited). Refuses future quarters and quarters that are already locked. */
export async function lockPeriod(period: string, actor: string, note = ''): Promise<void> {
  if (!isPeriod(period)) throw new UserFacingError('Unknown period. Use the form 2026-Q3.');
  if (isFuturePeriod(period)) throw new UserFacingError(`${period} has not started yet and cannot be locked.`);
  const cleanNote = note.trim().slice(0, 500);

  let rows: Array<{ period: string }>;
  try {
    rows = await query<{ period: string }>(
      `INSERT INTO accounting_period_locks (period, locked_by, note)
       VALUES ($1, $2, NULLIF($3, ''))
       ON CONFLICT (period) DO NOTHING
       RETURNING period`,
      [period, actor, cleanNote],
    );
  } catch (error) {
    if (isMissingTableError(error)) throw missingTable();
    throw error;
  }

  if (!rows.length) throw new UserFacingError(`${period} is already locked.`, 409);
  await recordAudit('period_lock', period, 'lock', actor, cleanNote ? { note: cleanNote } : {});
}

/** Unlocks a quarter (audited). */
export async function unlockPeriod(period: string, actor: string): Promise<void> {
  if (!isPeriod(period)) throw new UserFacingError('Unknown period. Use the form 2026-Q3.');

  let rows: PeriodLock[];
  try {
    rows = await query<PeriodLock>(
      `DELETE FROM accounting_period_locks WHERE period = $1 RETURNING period, locked_at, locked_by, note`,
      [period],
    );
  } catch (error) {
    if (isMissingTableError(error)) throw missingTable();
    throw error;
  }

  if (!rows.length) throw new UserFacingError(`${period} is not locked.`, 409);
  await recordAudit('period_lock', period, 'unlock', actor, {
    was_locked_by: rows[0].locked_by,
    was_locked_at: rows[0].locked_at instanceof Date ? rows[0].locked_at.toISOString() : String(rows[0].locked_at),
  });
}
