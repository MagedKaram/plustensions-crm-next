// The per-kind action factory: permission per action, ActionResult instead of throwing,
// revalidation, redirect after the detail delete, form parsing for the edit.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const next = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

vi.mock('next/cache', () => ({ revalidatePath: next.revalidatePath }));
vi.mock('next/navigation', () => ({ redirect: next.redirect }));

const session = vi.hoisted(() => ({
  requirePermission: vi.fn(),
  actorFor: (user: { username: string } | null) => (user ? `crm:${user.username}` : 'crm'),
}));
vi.mock('@/lib/session-server', () => session);

const records = vi.hoisted(() => ({
  updateRecordFields: vi.fn(),
  getRecord: vi.fn(),
  clearDuplicate: vi.fn(),
  voidRecord: vi.fn(),
  restoreRecord: vi.fn(),
  deleteRecord: vi.fn(),
}));
vi.mock('@/lib/accounting/records', () => records);

const columns = vi.hoisted(() => ({ getRecordColumns: vi.fn() }));
vi.mock('@/lib/accounting/columns', () => columns);
vi.mock('@/lib/accounting/db', () => ({ taxQuery: vi.fn(), bankQuery: vi.fn() }));

import { UserFacingError } from '@/lib/errors';
import { formText, makeAccountingActions } from '@/lib/accounting/actions';
import { EXPENSES, GOODS } from '@/lib/accounting/kinds';

function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}

const revalidated = () => next.revalidatePath.mock.calls.map(([path]) => path);
const permissions = () => session.requirePermission.mock.calls.map(([p]) => p);

beforeEach(() => {
  vi.clearAllMocks();
  session.requirePermission.mockResolvedValue({ username: 'ann', role: 'accountant' });
  columns.getRecordColumns.mockResolvedValue(new Set(['status', 'notes', 'review_reason', 'total_amount', 'invoice_date']));
  records.updateRecordFields.mockResolvedValue({ changes: { notes: { from: null, to: 'n' } }, warning: null });
  records.getRecord.mockResolvedValue({ id: 4, status: 'success', notes: '', review_reason: '', total_amount: '1.00', invoice_date: null });
});

describe.each([
  { kind: 'goods' as const, cfg: GOODS, listPath: '/tax/invoices', detail: (id: number) => `/tax/invoices/${id}` },
  { kind: 'expenses' as const, cfg: EXPENSES, listPath: '/bank', detail: (id: number) => `/bank/${id}` },
])('$kind actions', ({ kind, cfg, listPath, detail }) => {
  const actions = makeAccountingActions(kind);

  it('save: accounting.edit, parsed patch, actor, revalidates', async () => {
    const result = await actions.save(4, null, form({ status: 'manual_review', notes: ' n ', total_amount: '10,5', company_name: 'skipped' }));
    expect(result).toEqual({ ok: true, message: 'Saved (1 field changed).' });
    expect(permissions()).toEqual(['accounting.edit']);
    expect(records.updateRecordFields).toHaveBeenCalledWith(cfg, 4, { total_amount: '10.50', status: 'manual_review', notes: 'n' }, 'crm:ann');
    expect(revalidated()).toEqual([...cfg.deleteRevalidatePaths, listPath, detail(4)]);
  });

  it('save: validation errors are returned, nothing written', async () => {
    const result = await actions.save(4, null, form({ status: 'paid', total_amount: 'abc' }));
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ error: expect.stringContaining('Total (incl. VAT) must be a number') });
    expect(records.updateRecordFields).not.toHaveBeenCalled();
  });

  it('save: warning and nothing-changed messages', async () => {
    records.updateRecordFields.mockResolvedValueOnce({ changes: { total_amount: {} , notes: {} }, warning: 'The total (1.00) does not match' });
    expect(await actions.save(4, null, form({ notes: 'x' }))).toEqual({
      ok: true,
      message: 'Saved (2 fields changed). Warning: The total (1.00) does not match',
    });
    records.updateRecordFields.mockResolvedValueOnce({ changes: {}, warning: null });
    expect(await actions.save(4, null, form({ notes: 'x' }))).toEqual({ ok: true, message: 'Nothing changed.' });
    expect(next.revalidatePath).toHaveBeenCalledTimes(cfg.deleteRevalidatePaths.length + 2);
  });

  it('save: untouched fields are skipped, so an odd stored amount does not block the save', async () => {
    records.getRecord.mockResolvedValueOnce({ id: 4, status: 'failed', notes: 'old', total_amount: '12.345', invoice_date: null });
    // total_amount still holds the stored text; status '' = keep the current (non-whitelisted) status.
    const result = await actions.save(4, null, form({ status: '', notes: 'new', total_amount: '12.345' }));
    expect(result.ok).toBe(true);
    expect(records.updateRecordFields).toHaveBeenCalledWith(cfg, 4, { notes: 'new' }, 'crm:ann');
  });

  it('save: nothing touched -> ok, nothing written', async () => {
    const result = await actions.save(4, null, form({ status: 'success', notes: '', total_amount: '1.00' }));
    expect(result).toEqual({ ok: true, message: 'Nothing changed.' });
    expect(records.updateRecordFields).not.toHaveBeenCalled();
  });

  it('save: a missing record is a 404 message', async () => {
    records.getRecord.mockResolvedValueOnce(null);
    const result = await actions.save(4, null, form({ notes: 'x' }));
    expect(result).toEqual({ ok: false, error: `${cfg.labels.sentence} not found.` });
  });

  it('a permission error becomes ok:false (never thrown)', async () => {
    session.requirePermission.mockRejectedValueOnce(new UserFacingError('You do not have permission to do this.', 403));
    expect(await actions.save(4, null, form({ notes: 'x' }))).toEqual({ ok: false, error: 'You do not have permission to do this.' });
    expect(records.updateRecordFields).not.toHaveBeenCalled();
  });

  it('lock refusals and unexpected errors are returned', async () => {
    records.voidRecord.mockRejectedValueOnce(new UserFacingError('The period 2026-Q3 is locked.', 409));
    expect(await actions.void(4, null, form({ void_reason: 'x' }))).toEqual({ ok: false, error: 'The period 2026-Q3 is locked.' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    records.restoreRecord.mockRejectedValueOnce(new Error('pg down'));
    const result = await actions.restore(4, null, form({}));
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/^Could not restore the record \(ref [0-9a-f]{8}\)$/) });
    log.mockRestore();
  });

  it('void / restore / clear duplicate permissions and arguments', async () => {
    await actions.void(4, null, form({ void_reason: 'double' }));
    await actions.restore(4, null, form({}));
    await actions.clearDuplicate(4, null, form({}));
    expect(permissions()).toEqual(['accounting.void', 'accounting.void', 'accounting.edit']);
    expect(records.voidRecord).toHaveBeenCalledWith(cfg, 4, 'double', 'crm:ann');
    expect(records.restoreRecord).toHaveBeenCalledWith(cfg, 4, 'crm:ann');
    expect(records.clearDuplicate).toHaveBeenCalledWith(cfg, 4, 'crm:ann');
  });

  it('detail delete: accounting.delete, requires DELETE, no redirect on error', async () => {
    expect(await actions.deleteFromDetail(4, null, form({ delete_confirmation: 'delete' }))).toEqual({
      ok: false,
      error: 'Type DELETE to confirm invoice deletion.',
    });
    expect(records.deleteRecord).not.toHaveBeenCalled();
    expect(next.redirect).not.toHaveBeenCalled();
    expect(permissions()).toEqual(['accounting.delete']);
  });

  it('detail delete: deletes with actor, revalidates, redirects to the list', async () => {
    await expect(actions.deleteFromDetail(4, null, form({ delete_confirmation: ' DELETE ' }))).rejects.toThrow(`NEXT_REDIRECT ${listPath}`);
    expect(records.deleteRecord).toHaveBeenCalledWith(cfg, 4, 'crm:ann');
    expect(revalidated()).toEqual([...cfg.deleteRevalidatePaths, listPath]);
  });

  it('list delete: validates the id, returns ok', async () => {
    for (const id of [0, -1, 1.5, Number.NaN]) {
      expect(await actions.deleteFromList(id, null, form({}))).toEqual({ ok: false, error: 'Invalid invoice ID' });
    }
    expect(records.deleteRecord).not.toHaveBeenCalled();
    expect(await actions.deleteFromList(9, null, form({}))).toEqual({ ok: true, message: 'Deleted.' });
    expect(records.deleteRecord).toHaveBeenCalledWith(cfg, 9, 'crm:ann');
    expect(next.redirect).not.toHaveBeenCalled();
  });
});

describe('formText', () => {
  it('null when the field was not sent', () => {
    const fd = form({ a: 'x' });
    expect(formText(fd, 'a')).toBe('x');
    expect(formText(fd, 'b')).toBeNull();
  });
});
