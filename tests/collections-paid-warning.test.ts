// Mark paid while reminder v8 is still live: the paid date / method are dropped, so the CRM reports
// success with a warning (route, client interpretation, bulk results). Also the corrected
// "token columns missing" text. DB, session and n8n are mocked.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => db);

vi.mock('@/lib/session-server', () => ({
  requirePermission: vi.fn(async () => ({ username: 'ann', role: 'operator' })),
  actorFor: vi.fn(() => 'crm:ann'),
}));

const n8n = vi.hoisted(() => ({ callReminderAction: vi.fn() }));
vi.mock('@/lib/n8n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/n8n')>()),
  callReminderAction: n8n.callReminderAction,
}));

const probes = vi.hoisted(() => ({
  phase3: vi.fn(),
  optional: vi.fn(),
}));
vi.mock('@/lib/invoice-list', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/invoice-list')>()),
  invoicePhase3Columns: probes.phase3,
}));
vi.mock('@/lib/schema', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/schema')>()),
  invoiceOptionalColumns: probes.optional,
}));

import { NextRequest } from 'next/server';
import { GET, POST } from '@/app/api/actions/route';
import {
  bulkCounts,
  bulkResultFromOutcome,
  interpretActionResponse,
  paidStateWarning,
  parseStoredBulkRun,
  serializeBulkRun,
} from '@/app/components/invoices/action-client';
import { PAID_DETAILS_NOT_STORED_WARNING, paidDetailsWarning } from '@/lib/action-completion';

const pendingRow = { status: 'pending', reminder_count: 0, last_customer_reminder_at: null, next_admin_reminder_at: null, no_email: false };
const paidRow = { ...pendingRow, status: 'paid' };

/** Routes each SQL text to an answer; `stored` is what the paid_day/payment_method read returns. */
function fakeDb(stored: { paid_day: string | null; payment_method: string | null } | Error, opts: { armError?: Error } = {}) {
  let stateReads = 0;
  db.query.mockImplementation(async (sql: string) => {
    if (sql.includes('reminder_action_token = $2')) {
      if (opts.armError) throw opts.armError;
      return [{ invoice_number: '2026-1' }];
    }
    if (sql.includes('AS paid_day')) {
      if (stored instanceof Error) throw stored;
      return [stored];
    }
    if (sql.includes('reminder_action_token = NULL')) return [];
    if (sql.includes('reminder_count')) {
      stateReads += 1;
      return [stateReads === 1 ? pendingRow : paidRow];
    }
    return [];
  });
}

function post(body: Record<string, unknown>) {
  return POST(
    new NextRequest('http://crm.test/api/actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  db.query.mockReset();
  n8n.callReminderAction.mockReset();
  n8n.callReminderAction.mockResolvedValue({ ok: true, response: null, result: { ok: true, outcome: 'paid', message: null, reason: null }, timedOut: false });
  probes.phase3.mockResolvedValue({ sendingStartedAt: true, subtotalExclVat: true, vatAmount: true, paymentMethod: true, paymentNote: true, dueDateSource: true, paidAt: true });
  probes.optional.mockResolvedValue({ lastCustomerReminderAt: true, nextAdminReminderAt: true, deliveryStatus: true });
});

describe('paidDetailsWarning', () => {
  it('warns when a requested date or method was not stored', () => {
    expect(paidDetailsWarning({ paid_at: '2026-05-01' }, { paid_day: '2026-06-03', payment_method: null })).toBe(PAID_DETAILS_NOT_STORED_WARNING);
    expect(paidDetailsWarning({ payment_method: 'bank' }, { paid_day: '2026-06-03', payment_method: null })).toBe(PAID_DETAILS_NOT_STORED_WARNING);
    expect(paidDetailsWarning({ payment_method: 'cash' }, { paid_day: '2026-06-03', payment_method: 'other' })).toBe(PAID_DETAILS_NOT_STORED_WARNING);
  });

  it('is quiet when everything requested was stored, or nothing was requested', () => {
    expect(paidDetailsWarning({ paid_at: '2026-05-01', payment_method: 'bank' }, { paid_day: '2026-05-01', payment_method: 'bank' })).toBeNull();
    expect(paidDetailsWarning({}, { paid_day: '2026-06-03', payment_method: null })).toBeNull();
    expect(paidDetailsWarning({ payment_note: 'x' }, { paid_day: null, payment_method: null })).toBeNull();
    expect(PAID_DETAILS_NOT_STORED_WARNING).toMatch(/activate Reminder v9 after DB Migrations v2/);
  });
});

describe('POST /api/actions paid', () => {
  it('success with a warning when reminder v8 stored now() and no method', async () => {
    fakeDb({ paid_day: '2026-06-03', payment_method: null });
    const res = await post({ action: 'paid', invoice_number: '2026-1', paid_at: '2026-05-01', payment_method: 'bank' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, action: 'paid', invoice_number: '2026-1', warning: PAID_DETAILS_NOT_STORED_WARNING });
    const read = db.query.mock.calls.find(([sql]) => String(sql).includes('AS paid_day'));
    expect(String(read?.[0])).toContain(`AT TIME ZONE 'Europe/Amsterdam'`);
  });

  it('no warning when reminder v9 stored the details', async () => {
    fakeDb({ paid_day: '2026-05-01', payment_method: 'bank' });
    const res = await post({ action: 'paid', invoice_number: '2026-1', paid_at: '2026-05-01', payment_method: 'bank' });
    expect(await res.json()).toEqual({ ok: true, action: 'paid', invoice_number: '2026-1' });
  });

  it('missing payment_method column (before 002) counts as not stored', async () => {
    probes.phase3.mockResolvedValue({ paidAt: true, paymentMethod: false });
    fakeDb({ paid_day: '2026-05-01', payment_method: null });
    const res = await post({ action: 'paid', invoice_number: '2026-1', paid_at: '2026-05-01', payment_method: 'cash' });
    const body = await res.json();
    expect(body.warning).toBe(PAID_DETAILS_NOT_STORED_WARNING);
    const read = db.query.mock.calls.find(([sql]) => String(sql).includes('AS paid_day'));
    expect(String(read?.[0])).toContain('NULL::text AS payment_method');
  });

  it('a failed read keeps the plain success', async () => {
    fakeDb(new Error('boom'));
    const res = await post({ action: 'paid', invoice_number: '2026-1', paid_at: '2026-05-01' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, action: 'paid', invoice_number: '2026-1' });
  });

  it('no details requested: no extra read', async () => {
    fakeDb({ paid_day: '2026-06-03', payment_method: null });
    await post({ action: 'paid', invoice_number: '2026-1' });
    expect(db.query.mock.calls.some(([sql]) => String(sql).includes('AS paid_day'))).toBe(false);
  });

  it('GET returns the stored paid details of a paid row', async () => {
    db.query.mockImplementation(async (sql: string) =>
      sql.includes('AS paid_day') ? [{ paid_day: '2026-06-03', payment_method: null }] : [paidRow],
    );
    const res = await GET(new NextRequest('http://crm.test/api/actions?invoice_number=2026-1'));
    expect(await res.json()).toMatchObject({ status: 'paid', paid_day: '2026-06-03', payment_method: null });
  });
});

describe('token columns missing', () => {
  it('points to DB migration 001, not a reminder workflow', async () => {
    fakeDb({ paid_day: null, payment_method: null }, { armError: new Error('column "reminder_action_token" does not exist') });
    const res = await post({ action: 'snooze', invoice_number: '2026-1' });
    expect(res.status).toBe(500);
    const { error } = await res.json();
    expect(error).toMatch(/DB Migrations v1/);
    expect(error).not.toMatch(/Reminder v2/);
  });
});

describe('client side', () => {
  it('interpretActionResponse keeps the warning', () => {
    expect(interpretActionResponse('paid', 200, { ok: true, warning: 'W' })).toEqual({ kind: 'ok', message: 'Marked paid', warning: 'W' });
    expect(interpretActionResponse('paid', 200, { ok: true })).toEqual({ kind: 'ok', message: 'Marked paid' });
  });

  it('paidStateWarning reads the GET state of a slow Mark paid', () => {
    expect(paidStateWarning({ paid_at: '2026-05-01' }, { status: 'paid', paid_day: '2026-06-03', payment_method: null })).toBe(PAID_DETAILS_NOT_STORED_WARNING);
    expect(paidStateWarning({ paid_at: '2026-05-01' }, { status: 'paid', paid_day: '2026-05-01', payment_method: 'bank' })).toBeNull();
    // An older server without the fields: unknown, so no warning.
    expect(paidStateWarning({ paid_at: '2026-05-01' }, { status: 'paid' })).toBeNull();
  });

  it('bulk results show and count the warning, also after the reload', () => {
    const result = bulkResultFromOutcome({ kind: 'ok', message: 'Marked paid', warning: 'W' });
    expect(result).toEqual({ state: 'ok', message: 'W', warning: true });
    const rows = [
      { invoiceNumber: '1', ...result },
      { invoiceNumber: '2', state: 'ok' as const, message: 'Marked paid' },
    ];
    expect(bulkCounts(rows)).toMatchObject({ ok: 2, warnings: 1 });
    const restored = parseStoredBulkRun(serializeBulkRun('paid', rows, 1_000), 2_000);
    expect(restored?.results).toEqual(rows);
  });
});
