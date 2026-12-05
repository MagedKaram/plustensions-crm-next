// PATCH /api/invoices/<n> {action:'mark_sent'} (stuck rule, paid-upfront rows, delivery_status) and the
// DELETE route's invoice-number check. DB, session, events and n8n are mocked.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => db);

const session = vi.hoisted(() => ({
  requirePermission: vi.fn(async () => ({ username: 'admin', role: 'admin' })),
  actorFor: vi.fn(() => 'crm:admin'),
}));
vi.mock('@/lib/session-server', () => session);

const events = vi.hoisted(() => ({ recordInvoiceEvent: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock('@/lib/events', () => events);

const columns = vi.hoisted(() => ({ invoiceListColumns: vi.fn() }));
vi.mock('@/lib/invoice-list', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/invoice-list')>()),
  invoiceListColumns: columns.invoiceListColumns,
}));

const n8n = vi.hoisted(() => ({ callDeleteInvoice: vi.fn() }));
vi.mock('@/lib/n8n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/n8n')>()),
  callDeleteInvoice: n8n.callDeleteInvoice,
}));

import { NextRequest } from 'next/server';
import { DELETE, PATCH } from '@/app/api/invoices/[invoiceNumber]/route';
import { markSentMessage } from '@/app/components/invoices/action-client';
import {
  DELIVERY_STATUS_EMAILED,
  markSentSql,
  notStuckYetMessage,
  resolvedSendingStatusExpression,
  type InvoiceListColumns,
  type MarkSentColumns,
} from '@/lib/invoice-list';
import { isDeletableInvoiceNumber, undeletableInvoiceNumberMessage } from '@/lib/n8n';

const ALL_MARK_SENT: MarkSentColumns = { sentAt: true, sendingStartedAt: true, paymentMethod: true, paidAt: true, deliveryStatus: true };
const NONE_MARK_SENT: MarkSentColumns = { sentAt: false, sendingStartedAt: false, paymentMethod: false, paidAt: false, deliveryStatus: false };

function listColumns(flags: Partial<InvoiceListColumns>): InvoiceListColumns {
  return new Proxy(flags, { get: (target, key) => Boolean((target as Record<string | symbol, unknown>)[key]) }) as InvoiceListColumns;
}

function request(method: 'PATCH' | 'DELETE', invoice: string, body: Record<string, unknown>) {
  return new NextRequest(`http://crm.test/api/invoices/${encodeURIComponent(invoice)}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const context = (invoice: string) => ({ params: Promise.resolve({ invoiceNumber: encodeURIComponent(invoice) }) });

beforeEach(() => {
  db.query.mockReset();
  events.recordInvoiceEvent.mockClear();
  n8n.callDeleteInvoice.mockReset();
  columns.invoiceListColumns.mockResolvedValue(
    listColumns({ sentAt: true, sendingStartedAt: true, paymentMethod: true, paidAt: true, deliveryStatus: true }),
  );
});

describe('mark_sent SQL', () => {
  it('keeps paid-upfront and already-paid rows paid, else pending', () => {
    const expr = resolvedSendingStatusExpression(ALL_MARK_SENT);
    expect(expr).toContain(`= 'upfront'`);
    expect(expr).toContain('paid_at IS NOT NULL');
    expect(expr).toMatch(/^CASE WHEN .+ THEN 'paid' ELSE 'pending' END$/);
    expect(resolvedSendingStatusExpression({ paymentMethod: true, paidAt: false })).not.toContain('paid_at');
    expect(resolvedSendingStatusExpression({ paymentMethod: false, paidAt: false })).toBe(`'pending'`);
  });

  it('only touches a sending row that is stuck, sets sent_at and delivery_status, returns the status', () => {
    const sql = markSentSql(ALL_MARK_SENT);
    expect(sql).toContain(`status = 'sending'`);
    expect(sql).toContain(`sending_started_at < now() - interval '15 minutes'`);
    expect(sql).toContain('sent_at = COALESCE(sent_at, sending_started_at, now())');
    expect(sql).toContain(`delivery_status = '${DELIVERY_STATUS_EMAILED}'`);
    expect(DELIVERY_STATUS_EMAILED).toBe('emailed');
    expect(sql).toMatch(/RETURNING invoice_number, status,/);
    expect(sql).toContain('$1');
    expect(sql).not.toContain('$2');
  });

  it('degrades before migrations: no stuck check, no delivery_status, status pending', () => {
    const sql = markSentSql(NONE_MARK_SENT);
    expect(sql).not.toContain('interval');
    expect(sql).not.toContain('delivery_status');
    expect(sql).not.toContain('sent_at =');
    expect(sql).toContain(`SET status = 'pending'`);
    expect(sql).toContain('NULL::timestamptz AS sent_at');
  });

  it('explains a row that is not stuck yet', () => {
    const started = new Date('2026-06-01T10:00:00Z');
    const text = notStuckYetMessage(started, started.getTime() + 5 * 60 * 1000);
    expect(text).toMatch(/less than 15 minutes ago/);
    expect(text).toMatch(/possible from 01-06-2026 12:15/);
    expect(notStuckYetMessage(null)).toMatch(/not recorded/);
  });

  it('UI text follows the status the server set', () => {
    expect(markSentMessage('pending')).toMatch(/pending now/);
    expect(markSentMessage('paid')).toMatch(/stays paid/);
  });
});

describe('PATCH mark_sent', () => {
  it('a stuck paid-upfront row stays paid; event and answer carry the real status', async () => {
    db.query.mockResolvedValueOnce([
      { invoice_number: '2026-7', status: 'paid', sent_at: '2026-06-01T10:00:00Z', sending_started_at: '2026-06-01T10:00:00Z' },
    ]);
    const res = await PATCH(request('PATCH', '2026-7', { action: 'mark_sent' }), context('2026-7'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, invoice_number: '2026-7', status: 'paid' });
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain(`= 'upfront'`);
    expect(params).toEqual(['2026-7']);
    expect(events.recordInvoiceEvent).toHaveBeenCalledWith(
      '2026-7',
      'sending_resolved',
      expect.objectContaining({ resolution: 'mark_sent', new_status: 'paid' }),
      'crm:admin',
    );
  });

  it('a normal stuck row becomes pending', async () => {
    db.query.mockResolvedValueOnce([{ invoice_number: '2026-8', status: 'pending', sent_at: null, sending_started_at: null }]);
    const res = await PATCH(request('PATCH', '2026-8', { action: 'mark_sent' }), context('2026-8'));
    expect((await res.json()).status).toBe('pending');
    expect(events.recordInvoiceEvent.mock.calls[0][2]).toMatchObject({ new_status: 'pending' });
  });

  it('refuses (409) a row that went into sending less than 15 minutes ago', async () => {
    db.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ status: 'sending', sending_started_at: new Date(), sending_stuck: false }]);
    const res = await PATCH(request('PATCH', '2026-9', { action: 'mark_sent' }), context('2026-9'));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/less than 15 minutes ago/);
    expect(events.recordInvoiceEvent).not.toHaveBeenCalled();
  });

  it('409 for a row that is not sending, 404 for a missing row', async () => {
    db.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ status: 'pending', sending_started_at: null, sending_stuck: false }]);
    const notSending = await PATCH(request('PATCH', '2026-10', { action: 'mark_sent' }), context('2026-10'));
    expect(notSending.status).toBe(409);
    expect((await notSending.json()).error).toMatch(/not in the sending state \(current status: pending\)/);

    db.query.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const missing = await PATCH(request('PATCH', '2026-11', { action: 'mark_sent' }), context('2026-11'));
    expect(missing.status).toBe(404);
  });

  it('before migration 002 (no sending_started_at) keeps the old behaviour: no stuck check', async () => {
    columns.invoiceListColumns.mockResolvedValue(listColumns({ sentAt: true }));
    db.query.mockResolvedValueOnce([{ invoice_number: '2026-12', status: 'pending', sent_at: null, sending_started_at: null }]);
    const res = await PATCH(request('PATCH', '2026-12', { action: 'mark_sent' }), context('2026-12'));
    expect(res.status).toBe(200);
    const sql = String(db.query.mock.calls[0][0]);
    expect(sql).not.toContain('interval');
    expect(sql).toContain(`SET status = 'pending'`);
  });
});

describe('DELETE invoice-number check', () => {
  it('matches the pattern delete v7 accepts', () => {
    expect(isDeletableInvoiceNumber('2026-114')).toBe(true);
    expect(isDeletableInvoiceNumber('INV_2026.7')).toBe(true);
    expect(isDeletableInvoiceNumber('2026/114')).toBe(false);
    expect(isDeletableInvoiceNumber('2026 114')).toBe(false);
    expect(isDeletableInvoiceNumber('')).toBe(false);
    expect(undeletableInvoiceNumberMessage('2026/114')).toMatch(/"2026\/114".+cannot be deleted through the CRM/);
  });

  it('answers 400 before any DB or n8n call', async () => {
    const res = await DELETE(request('DELETE', '2026/114', { confirm: '2026/114' }), context('2026/114'));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/cannot be deleted through the CRM/);
    expect(db.query).not.toHaveBeenCalled();
    expect(n8n.callDeleteInvoice).not.toHaveBeenCalled();
  });

  it('still deletes a valid number through n8n', async () => {
    db.query.mockResolvedValueOnce([{ invoice_number: '2026-5', status: 'pending' }]);
    n8n.callDeleteInvoice.mockResolvedValueOnce({ ok: true });
    const res = await DELETE(request('DELETE', '2026-5', { confirm: '2026-5' }), context('2026-5'));
    expect(res.status).toBe(200);
    expect(n8n.callDeleteInvoice).toHaveBeenCalledWith('2026-5', { actor: 'crm:admin' });
  });
});
