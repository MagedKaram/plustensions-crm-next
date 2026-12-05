import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BULK_RESULTS_MAX_AGE_MS,
  bulkCounts,
  bulkResultFromOutcome,
  interpretActionResponse,
  parseStoredBulkRun,
  planBulkRun,
  pruneSelection,
  serializeBulkRun,
  visibleSelectedCount,
} from '@/app/components/invoices/action-client';
import { callDeleteInvoice, callReminderAction, definedOnly, isDeleteUnconfirmedError } from '@/lib/n8n';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('interpretActionResponse', () => {
  it('success messages per action', () => {
    expect(interpretActionResponse('paid', 200, { ok: true })).toEqual({ kind: 'ok', message: 'Marked paid' });
    expect(interpretActionResponse('snooze', 200, { ok: true })).toEqual({ kind: 'ok', message: 'Snoozed for 7 days' });
    expect(interpretActionResponse('resend', 200, { ok: true, already_paid: true, message: 'Already paid.' })).toEqual({
      kind: 'ok', message: 'Already paid.', alreadyPaid: true,
    });
  });

  it('processing, 401, 403, cooldown 409 and gateway timeouts', () => {
    expect(interpretActionResponse('paid', 202, { processing: true, message: 'Still going' })).toEqual({ kind: 'processing', message: 'Still going' });
    expect(interpretActionResponse('paid', 401, {}).kind).toBe('unauthorized');
    expect(interpretActionResponse('paid', 403, { error: 'You do not have permission to do this.' })).toMatchObject({
      kind: 'error', message: 'You do not have permission to do this.', status: 403,
    });
    expect(interpretActionResponse('paid', 403, null)).toMatchObject({ kind: 'error', message: 'You do not have permission to do this.' });
    expect(interpretActionResponse('resend', 409, { error: 'A reminder was sent on ...' })).toMatchObject({ kind: 'error', status: 409 });
    expect(interpretActionResponse('resend', 504, {}).message).toMatch(/No answer in time/);
    expect(interpretActionResponse('resend', 500, {}).message).toBe('Action failed');
  });
});

describe('bulk planning', () => {
  const items = [
    { invoiceNumber: '1', resendable: true },
    { invoiceNumber: '2', resendable: false, resendReason: 'No customer email' },
    { invoiceNumber: '3', resendable: true },
  ];

  it('keeps page order, only selected rows, skips non-resendable rows for resend only', () => {
    const selected = new Set(['3', '2']);
    expect(planBulkRun('resend', items, selected)).toEqual([
      { invoiceNumber: '2', state: 'skipped', message: 'No customer email' },
      { invoiceNumber: '3', state: 'queued', message: '' },
    ]);
    expect(planBulkRun('snooze', items, selected).map((r) => r.state)).toEqual(['queued', 'queued']);
  });

  it('result mapping and counts', () => {
    expect(bulkResultFromOutcome({ kind: 'ok', message: 'Done' })).toEqual({ state: 'ok', message: 'Done' });
    expect(bulkResultFromOutcome({ kind: 'error', message: 'x' }).state).toBe('error');
    expect(bulkResultFromOutcome({ kind: 'processing', message: 'Wait.' }).state).toBe('processing');
    expect(
      bulkCounts([
        { invoiceNumber: '1', state: 'ok', message: '' },
        { invoiceNumber: '2', state: 'error', message: '' },
        { invoiceNumber: '3', state: 'skipped', message: '' },
        { invoiceNumber: '4', state: 'queued', message: '' },
      ]),
    ).toEqual({ total: 4, finished: 3, ok: 1, warnings: 0, processing: 0, failed: 1, skipped: 1 });
  });
});

describe('lib/n8n', () => {
  it('definedOnly drops empty optional fields', () => {
    expect(definedOnly({ a: 'x', b: undefined, c: null, d: '' })).toEqual({ a: 'x' });
  });

  it('callReminderAction forwards paid details and actor in the body', async () => {
    vi.stubEnv('N8N_BASE_URL', 'https://n8n.test/');
    vi.stubEnv('REMINDER_WEBHOOK_SECRET', 'a-secret-of-16-chars-plus');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, outcome: 'paid', message: null, reason: null })));
    vi.stubGlobal('fetch', fetchMock);
    const res = await callReminderAction('paid', '2026-1', 'tok', {
      paid_at: '2026-06-01', payment_method: 'cash', payment_note: undefined, actor: 'crm:ann',
    });
    expect(res.result?.outcome).toBe('paid');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://n8n.test/webhook/invoice-reminder-action');
    expect(JSON.parse(String(init.body))).toEqual({
      action: 'paid', invoice_number: '2026-1', action_token: 'tok', callback_chat_id: null, callback_from_user_id: null,
      paid_at: '2026-06-01', payment_method: 'cash', actor: 'crm:ann',
    });
  });

  it('callDeleteInvoice sends actor and gives up after 60 s with a clear message', async () => {
    vi.useFakeTimers();
    vi.stubEnv('N8N_BASE_URL', 'https://n8n.test');
    vi.stubEnv('N8N_WEBHOOK_TOKEN', 'token-token-token');
    vi.stubEnv('N8N_CUSTOMER_DELETE_WEBHOOK_URL', '');
    vi.stubEnv('N8N_DELETE_INVOICE_WEBHOOK_URL', '');
    let body = '';
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        body = String(init.body);
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }),
    );
    const pending = callDeleteInvoice('2026-9', { actor: 'crm:admin' });
    const assertion = expect(pending).rejects.toMatchObject({ status: 504, message: expect.stringMatching(/Refresh the page/) });
    const unconfirmed = pending.catch((error: unknown) => isDeleteUnconfirmedError(error));
    await vi.advanceTimersByTimeAsync(59_999);
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(await unconfirmed).toBe(true);
    expect(JSON.parse(body)).toEqual({ invoice_number: '2026-9', confirm: '2026-9', actor: 'crm:admin' });
  });
});

describe('bulk results across the reload', () => {
  const results = [
    { invoiceNumber: '2026-1', state: 'ok' as const, message: 'Reminder sent' },
    { invoiceNumber: '2026-2', state: 'error' as const, message: 'Mollie said no' },
  ];

  it('round-trips a finished run', () => {
    const text = serializeBulkRun('resend', results, 1_000);
    expect(parseStoredBulkRun(text, 2_000)).toEqual({ action: 'resend', results, savedAt: 1_000 });
  });

  it('ignores old, future, malformed or missing data', () => {
    const text = serializeBulkRun('snooze', results, 1_000);
    expect(parseStoredBulkRun(text, 1_000 + BULK_RESULTS_MAX_AGE_MS + 1)).toBeNull();
    expect(parseStoredBulkRun(text, 999)).toBeNull();
    expect(parseStoredBulkRun(null)).toBeNull();
    expect(parseStoredBulkRun('{not json')).toBeNull();
    expect(parseStoredBulkRun(JSON.stringify({ action: 'delete', results, savedAt: 1 }), 2)).toBeNull();
    expect(parseStoredBulkRun(JSON.stringify({ action: 'paid', results: [{ invoiceNumber: 'x', state: 'weird' }], savedAt: 1 }), 2)).toBeNull();
  });
});

describe('bulk selection against the listed rows', () => {
  const items = [
    { invoiceNumber: '1', resendable: true },
    { invoiceNumber: '2', resendable: true },
  ];

  it('counts only selected rows that are listed', () => {
    expect(visibleSelectedCount(new Set(['1', '9', '8']), items)).toBe(1);
    expect(visibleSelectedCount(new Set(), items)).toBe(0);
  });

  it('prunes rows from other pages / filters, and keeps the same Set when nothing changes', () => {
    const kept = new Set(['1', '2']);
    expect(pruneSelection(kept, items)).toBe(kept);
    const pruned = pruneSelection(new Set(['2', '7']), items);
    expect([...pruned]).toEqual(['2']);
    expect([...pruneSelection(new Set(['7']), [])]).toEqual([]);
  });
});
