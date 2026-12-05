// Pure helpers for the customer-invoice actions (Resend / Snooze / Mark paid) of /api/actions.
// No DB, no Next imports: unit-tested in tests/collections-action-completion.test.ts.

import { todayIso } from './format';
import type { DbTimestamp } from './types';

export type ReminderActionName = 'resend' | 'snooze' | 'paid';

/** The invoice columns the action route reads before and after an action. */
export type InvoiceActionState = {
  status: string | null;
  reminder_count: number | null;
  last_customer_reminder_at: DbTimestamp | null;
  next_admin_reminder_at: DbTimestamp | null;
  no_email: boolean | null;
};

/**
 * n8n sets next_admin_reminder_at to the start of the Amsterdam day + 7 days: 6-7 days ahead
 * (a bit less near midnight or across a DST change, hence the 2 h slack).
 */
export const SNOOZE_MIN_AHEAD_MS = 6 * 24 * 60 * 60 * 1000 - 2 * 60 * 60 * 1000;

/**
 * node-postgres returns timestamptz as a NEW Date object on every read, so comparing
 * two reads with === / !== is always 'different'. Compare epoch milliseconds instead.
 */
export function timeMs(value: DbTimestamp | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function asCount(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function reminderTimestampAdvanced(before: InvoiceActionState, after: InvoiceActionState): boolean {
  const afterMs = timeMs(after.last_customer_reminder_at);
  if (afterMs === null) return false;
  const beforeMs = timeMs(before.last_customer_reminder_at);
  return beforeMs === null || afterMs > beforeMs;
}

/** reminder_count went up or last_customer_reminder_at moved forward. */
export function reminderAdvanced(before: InvoiceActionState, after: InvoiceActionState): boolean {
  return asCount(after.reminder_count) > asCount(before.reminder_count) || reminderTimestampAdvanced(before, after);
}

export function isPaidStatus(status: string | null | undefined): boolean {
  return String(status || '').toLowerCase() === 'paid';
}

/** The snooze target was written: next_admin_reminder_at is (about) 7 days ahead of `now`. */
export function snoozeTargetReached(after: InvoiceActionState, now: number = Date.now()): boolean {
  const next = timeMs(after.next_admin_reminder_at) ?? 0;
  return next > now + SNOOZE_MIN_AHEAD_MS;
}

/** Whether the DB row shows the effect of `action` (compared with the row read before it). */
export function actionCompleted(
  action: ReminderActionName,
  before: InvoiceActionState,
  after: InvoiceActionState,
  now: number = Date.now(),
): boolean {
  if (action === 'paid') return isPaidStatus(after.status);

  if (action === 'resend') {
    // The reminder flow asks Mollie first: if the customer already paid, it marks the invoice
    // paid and sends no e-mail. That also ends the action.
    if (isPaidStatus(after.status)) return true;
    return reminderAdvanced(before, after);
  }

  if (action === 'snooze') {
    // A second Snooze on the same day writes the same value, so "moved forward" (next > before)
    // would never become true; check the target instead. Prompt arming is < 25h ahead, so it never passes.
    return snoozeTargetReached(after, now);
  }

  return false;
}

// ------------------------------------------------------------------------------------------------
// Resend cooldown
// ------------------------------------------------------------------------------------------------

export const DEFAULT_RESEND_COOLDOWN_HOURS = 24;
export const MAX_RESEND_COOLDOWN_HOURS = 168;

/**
 * RESEND_COOLDOWN_HOURS: whole hours between two customer reminders sent from the CRM.
 * Default 24, 0 disables the cooldown, values above 168 are capped at 168, anything else
 * (negative, decimal, text) falls back to the default.
 */
export function resendCooldownHours(raw: string | undefined = process.env.RESEND_COOLDOWN_HOURS): number {
  const text = String(raw ?? '').trim();
  if (!/^\d{1,6}$/.test(text)) return DEFAULT_RESEND_COOLDOWN_HOURS;
  return Math.min(Number(text), MAX_RESEND_COOLDOWN_HOURS);
}

/**
 * When the next Resend is allowed, or null when it is allowed now (no earlier reminder,
 * cooldown disabled or already over).
 */
export function resendBlockedUntil(
  lastReminderAt: DbTimestamp | null | undefined,
  hours: number = resendCooldownHours(),
  now: number = Date.now(),
): Date | null {
  if (!hours || hours <= 0) return null;
  const last = timeMs(lastReminderAt);
  if (last === null) return null;
  const until = last + hours * 60 * 60 * 1000;
  return until > now ? new Date(until) : null;
}

// ------------------------------------------------------------------------------------------------
// Mark paid details
// ------------------------------------------------------------------------------------------------

export const PAYMENT_METHODS = ['bank', 'cash', 'mollie', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  bank: 'Bank transfer',
  cash: 'Cash',
  mollie: 'Mollie',
  other: 'Other',
};
export const PAYMENT_NOTE_MAX = 500;

export type PaidDetails = {
  paid_at?: string;
  payment_method?: PaymentMethod;
  payment_note?: string;
};

export type PaidDetailsResult = { ok: true; value: PaidDetails } | { ok: false; error: string };

function realDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

/**
 * Shown after a successful Mark paid whose paid date / method did not end up in the row: reminder v8
 * (still live before the v9 swap) ignores them and stores paid_at = now() and no method.
 */
export const PAID_DETAILS_NOT_STORED_WARNING =
  'Marked paid, but the reminder flow did not store the paid date/method — activate Reminder v9 after DB Migrations v2.';

/** What the row holds after Mark paid: paid_at as an Amsterdam calendar day, and payment_method. */
export type StoredPaidDetails = {
  /** 'YYYY-MM-DD' (Europe/Amsterdam) or null (no paid_at, or the column is missing). */
  paid_day: string | null;
  /** null when not set or the column is missing (before migration 002). */
  payment_method: string | null;
};

/**
 * The warning text when the request carried a paid date or method and the stored row differs
 * (reminder v9 stores the date as 12:00 Amsterdam, so the Amsterdam day matches); null when all
 * requested details were stored. The note is not compared (the flow may trim it).
 */
export function paidDetailsWarning(requested: PaidDetails, stored: StoredPaidDetails): string | null {
  const dateLost = Boolean(requested.paid_at) && String(stored.paid_day ?? '').slice(0, 10) !== requested.paid_at;
  const methodLost =
    Boolean(requested.payment_method) &&
    String(stored.payment_method ?? '').trim().toLowerCase() !== requested.payment_method;
  return dateLost || methodLost ? PAID_DETAILS_NOT_STORED_WARNING : null;
}

/**
 * Validates the optional Mark paid fields. All three are optional (older clients and n8n
 * Reminder v8 send none: the flow then uses now()). paid_at: YYYY-MM-DD, a real date, year >= 2000,
 * not after today in Europe/Amsterdam. payment_method: bank | cash | mollie | other.
 * payment_note: trimmed, at most 500 characters, '' is dropped.
 */
export function validatePaidDetails(
  input: { paid_at?: unknown; payment_method?: unknown; payment_note?: unknown },
  now: Date = new Date(),
): PaidDetailsResult {
  const value: PaidDetails = {};

  const paidAt = input.paid_at === null || input.paid_at === undefined ? '' : String(input.paid_at).trim();
  if (paidAt) {
    if (!realDate(paidAt)) return { ok: false, error: 'Paid date must be a date as YYYY-MM-DD.' };
    if (Number(paidAt.slice(0, 4)) < 2000) return { ok: false, error: 'Paid date must be in the year 2000 or later.' };
    if (paidAt > todayIso(now)) return { ok: false, error: 'Paid date cannot be in the future.' };
    value.paid_at = paidAt;
  }

  const method =
    input.payment_method === null || input.payment_method === undefined
      ? ''
      : String(input.payment_method).trim().toLowerCase();
  if (method) {
    if (!(PAYMENT_METHODS as readonly string[]).includes(method)) {
      return { ok: false, error: `Payment method must be one of: ${PAYMENT_METHODS.join(', ')}.` };
    }
    value.payment_method = method as PaymentMethod;
  }

  if (input.payment_note !== null && input.payment_note !== undefined) {
    if (typeof input.payment_note !== 'string') return { ok: false, error: 'Payment note must be text.' };
    const note = input.payment_note.trim();
    if (note.length > PAYMENT_NOTE_MAX) {
      return { ok: false, error: `Payment note is too long (at most ${PAYMENT_NOTE_MAX} characters).` };
    }
    if (note) value.payment_note = note;
  }

  return { ok: true, value };
}
