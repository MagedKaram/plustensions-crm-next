import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESEND_COOLDOWN_HOURS,
  SNOOZE_MIN_AHEAD_MS,
  actionCompleted,
  asCount,
  reminderAdvanced,
  reminderTimestampAdvanced,
  resendBlockedUntil,
  resendCooldownHours,
  snoozeTargetReached,
  timeMs,
  validatePaidDetails,
  type InvoiceActionState,
} from '@/lib/action-completion';

const NOW = new Date('2026-06-15T10:00:00Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function state(patch: Partial<InvoiceActionState> = {}): InvoiceActionState {
  return {
    status: 'pending',
    reminder_count: 1,
    last_customer_reminder_at: null,
    next_admin_reminder_at: null,
    no_email: false,
    ...patch,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('timeMs / asCount', () => {
  it('compares timestamps by value, not by object identity', () => {
    expect(timeMs(new Date('2026-01-01T00:00:00Z'))).toBe(Date.UTC(2026, 0, 1));
    expect(timeMs('2026-01-01T00:00:00Z')).toBe(Date.UTC(2026, 0, 1));
    expect(timeMs(null)).toBeNull();
    expect(timeMs('')).toBeNull();
    expect(timeMs('not a date')).toBeNull();
  });

  it('asCount reads null and junk as 0', () => {
    expect(asCount(null)).toBe(0);
    expect(asCount(undefined)).toBe(0);
    expect(asCount(3)).toBe(3);
    expect(asCount('2')).toBe(2);
    expect(asCount('x')).toBe(0);
  });
});

describe('actionCompleted', () => {
  it('paid: done once the status is paid', () => {
    expect(actionCompleted('paid', state(), state({ status: 'pending' }))).toBe(false);
    expect(actionCompleted('paid', state(), state({ status: 'PAID' }))).toBe(true);
  });

  it('resend: count up, timestamp forward, or paid found in Mollie', () => {
    const before = state({ reminder_count: 1, last_customer_reminder_at: new Date(NOW.getTime() - 3 * DAY) });
    expect(actionCompleted('resend', before, state({ ...before }))).toBe(false);
    // Same instant read twice gives two Date objects: still "not advanced".
    expect(actionCompleted('resend', before, state({ ...before, last_customer_reminder_at: new Date(NOW.getTime() - 3 * DAY) }))).toBe(false);
    expect(actionCompleted('resend', before, state({ ...before, reminder_count: 2 }))).toBe(true);
    expect(actionCompleted('resend', before, state({ ...before, last_customer_reminder_at: NOW }))).toBe(true);
    expect(actionCompleted('resend', before, state({ ...before, status: 'paid' }))).toBe(true);
  });

  it('resend: a first reminder (no earlier timestamp) counts as advanced', () => {
    const before = state({ reminder_count: 0 });
    expect(reminderTimestampAdvanced(before, state({ reminder_count: 0, last_customer_reminder_at: NOW }))).toBe(true);
    expect(reminderAdvanced(before, state({ reminder_count: 0 }))).toBe(false);
  });

  it('snooze: next admin reminder about 7 days ahead of the current (fake) clock', () => {
    const in7d = new Date(NOW.getTime() + 7 * DAY);
    const in25h = new Date(NOW.getTime() + 25 * HOUR);
    expect(actionCompleted('snooze', state(), state({ next_admin_reminder_at: in7d }))).toBe(true);
    expect(actionCompleted('snooze', state(), state({ next_admin_reminder_at: in25h }))).toBe(false);
    expect(snoozeTargetReached(state({ next_admin_reminder_at: new Date(NOW.getTime() + SNOOZE_MIN_AHEAD_MS + 1) }))).toBe(true);
    expect(snoozeTargetReached(state({ next_admin_reminder_at: new Date(NOW.getTime() + SNOOZE_MIN_AHEAD_MS) }))).toBe(false);
    // Time passes: the same value no longer counts as "7 days ahead".
    vi.advanceTimersByTime(2 * DAY);
    expect(actionCompleted('snooze', state(), state({ next_admin_reminder_at: in7d }))).toBe(false);
  });
});

describe('resend cooldown', () => {
  it('RESEND_COOLDOWN_HOURS: default 24, 0 disables, capped at 168, junk -> default', () => {
    expect(resendCooldownHours(undefined)).toBe(DEFAULT_RESEND_COOLDOWN_HOURS);
    for (const [raw, want] of [
      ['', 24], ['0', 0], ['1', 1], [' 12 ', 12], ['168', 168], ['169', 168], ['1000', 168],
      ['-1', 24], ['1.5', 24], ['abc', 24], ['1e2', 24],
    ] as const) {
      expect(resendCooldownHours(raw), raw).toBe(want);
    }
    vi.stubEnv('RESEND_COOLDOWN_HOURS', '6');
    expect(resendCooldownHours()).toBe(6);
  });

  it('blocks until last reminder + cooldown', () => {
    const last = new Date(NOW.getTime() - 2 * HOUR);
    expect(resendBlockedUntil(last, 24)?.toISOString()).toBe(new Date(last.getTime() + 24 * HOUR).toISOString());
    expect(resendBlockedUntil(last, 1)).toBeNull();
    expect(resendBlockedUntil(last, 0)).toBeNull();
    expect(resendBlockedUntil(null, 24)).toBeNull();
    expect(resendBlockedUntil(last.toISOString(), 24)).not.toBeNull();
  });

  it('uses the current clock', () => {
    const last = new Date(NOW.getTime() - 2 * HOUR);
    expect(resendBlockedUntil(last, 24)).not.toBeNull();
    vi.advanceTimersByTime(22 * HOUR + 1);
    expect(resendBlockedUntil(last, 24)).toBeNull();
  });
});

describe('validatePaidDetails', () => {
  it('accepts no fields at all (older clients, Reminder v8)', () => {
    expect(validatePaidDetails({})).toEqual({ ok: true, value: {} });
  });

  it('accepts a full valid set and trims the note', () => {
    expect(validatePaidDetails({ paid_at: '2026-06-15', payment_method: 'Bank', payment_note: '  ref 123  ' })).toEqual({
      ok: true,
      value: { paid_at: '2026-06-15', payment_method: 'bank', payment_note: 'ref 123' },
    });
  });

  it('rejects bad dates, future dates and years before 2000', () => {
    expect(validatePaidDetails({ paid_at: '15-06-2026' }).ok).toBe(false);
    expect(validatePaidDetails({ paid_at: '2026-02-30' }).ok).toBe(false);
    expect(validatePaidDetails({ paid_at: '2026-06-16' })).toEqual({ ok: false, error: 'Paid date cannot be in the future.' });
    expect(validatePaidDetails({ paid_at: '1999-12-31' }).ok).toBe(false);
    expect(validatePaidDetails({ paid_at: '2000-01-01' }).ok).toBe(true);
  });

  it('"today" is the Amsterdam calendar day', () => {
    // 22:30 UTC on 31 March = 00:30 on 1 April in Amsterdam (CEST).
    vi.setSystemTime(new Date('2026-03-31T22:30:00Z'));
    expect(validatePaidDetails({ paid_at: '2026-04-01' }).ok).toBe(true);
    expect(validatePaidDetails({ paid_at: '2026-04-02' }).ok).toBe(false);
  });

  it('whitelists the method and caps the note', () => {
    expect(validatePaidDetails({ payment_method: 'crypto' }).ok).toBe(false);
    for (const m of ['bank', 'cash', 'mollie', 'other']) expect(validatePaidDetails({ payment_method: m }).ok).toBe(true);
    expect(validatePaidDetails({ payment_note: 'x'.repeat(500) }).ok).toBe(true);
    expect(validatePaidDetails({ payment_note: 'x'.repeat(501) }).ok).toBe(false);
    expect(validatePaidDetails({ payment_note: `  ${'x'.repeat(500)}  ` }).ok).toBe(true);
    expect(validatePaidDetails({ payment_note: 12 }).ok).toBe(false);
    expect(validatePaidDetails({ payment_note: '   ' })).toEqual({ ok: true, value: {} });
  });
});
