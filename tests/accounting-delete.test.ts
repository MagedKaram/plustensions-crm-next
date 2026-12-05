// lib/delete-everywhere.ts: request body (with optional actor) and the 60 s timeout.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DELETE_TIMEOUT_MS,
  auditRowsOf,
  deleteInvoiceEverywhere,
  deleteRequestBody,
  isTimeoutError,
} from '@/lib/delete-everywhere';

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubEnv('N8N_ACCOUNTING_DELETE_WEBHOOK_URL', 'https://n8n.test/webhook/del');
  vi.stubEnv('N8N_WEBHOOK_TOKEN', 'tok');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('deleteRequestBody', () => {
  it('keeps the v1 contract and adds actor only when given', () => {
    expect(deleteRequestBody(5, 'current', 'k', undefined)).toEqual({ kind: 'goods', route: 'current', id: 5, dedupe_key: 'k', confirm: '5' });
    expect(deleteRequestBody(6, 'bank', 'k', 'crm:ann')).toEqual({
      kind: 'expense',
      route: 'bank',
      id: 6,
      dedupe_key: 'k',
      confirm: '6',
      actor: 'crm:ann',
    });
  });
});

describe('deleteInvoiceEverywhere', () => {
  it('posts the body with the token and a 60 s timeout signal', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await deleteInvoiceEverywhere(5, 'bank', 'k-5', 'crm:ann');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://n8n.test/webhook/del');
    expect(init.headers['X-CRM-Token']).toBe('tok');
    expect(JSON.parse(init.body)).toMatchObject({ id: 5, actor: 'crm:ann', dedupe_key: 'k-5' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(DELETE_TIMEOUT_MS).toBe(60_000);
  });

  it('returns the parsed reply with audit_rows (v2) normalised to a number', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true, type: 'accounting_record', id: 5, database_deleted: true, audit_rows: '1' }), { status: 200 }),
    );
    await expect(deleteInvoiceEverywhere(5, 'current', 'k')).resolves.toMatchObject({
      ok: true,
      id: 5,
      database_deleted: true,
      audit_rows: 1,
    });
  });

  it('a v1 reply without audit_rows reports 0', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await expect(deleteInvoiceEverywhere(5, 'current', 'k')).resolves.toEqual({ ok: true, audit_rows: 0 });
  });

  it('a timeout becomes a clear 504 message', async () => {
    fetchMock.mockRejectedValue(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
    await expect(deleteInvoiceEverywhere(5, 'current', 'k')).rejects.toMatchObject({
      name: 'UserFacingError',
      status: 504,
      message: expect.stringContaining('60 seconds'),
    });
  });

  it('a timeout while reading the body (headers already sent) gets the same 504 message', async () => {
    const stalled = {
      ok: true,
      status: 200,
      text: () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
    };
    fetchMock.mockResolvedValue(stalled);
    await expect(deleteInvoiceEverywhere(5, 'current', 'k')).rejects.toMatchObject({
      name: 'UserFacingError',
      status: 504,
      message: expect.stringContaining('check whether the record is gone'),
    });
  });

  it('isTimeoutError recognises TimeoutError / AbortError only', () => {
    expect(isTimeoutError(new DOMException('x', 'TimeoutError'))).toBe(true);
    expect(isTimeoutError(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(true);
    expect(isTimeoutError(new Error('x'))).toBe(false);
    expect(isTimeoutError(null)).toBe(false);
    expect(isTimeoutError('TimeoutError')).toBe(false);
  });

  it('refuses without a dedupe key and passes the flow error text', async () => {
    await expect(deleteInvoiceEverywhere(5, 'current', '')).rejects.toMatchObject({ status: 409 });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: false, error: 'Record not found' }), { status: 404 }));
    await expect(deleteInvoiceEverywhere(5, 'current', 'k')).rejects.toMatchObject({ message: 'Record not found', status: 502 });
  });
});

describe('auditRowsOf', () => {
  it('reads numbers and numeric text, 0 otherwise', () => {
    expect(auditRowsOf({ audit_rows: 1 })).toBe(1);
    expect(auditRowsOf({ audit_rows: '2' })).toBe(2);
    expect(auditRowsOf({ audit_rows: 0 })).toBe(0);
    expect(auditRowsOf({ audit_rows: 'x' })).toBe(0);
    expect(auditRowsOf({ audit_rows: '' })).toBe(0);
    expect(auditRowsOf({ audit_rows: -1 })).toBe(0);
    expect(auditRowsOf({})).toBe(0);
    expect(auditRowsOf(null)).toBe(0);
  });
});
