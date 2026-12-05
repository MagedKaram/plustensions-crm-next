// lib/accounting/records.ts write paths against a mocked DB: only changed fields are written,
// locks and void state are checked first, and every change is audited.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ taxQuery: vi.fn(), bankQuery: vi.fn() }));
vi.mock('@/lib/accounting/db', () => db);

const audit = vi.hoisted(() => ({ recordAudit: vi.fn() }));
vi.mock('@/lib/audit', () => audit);

const periods = vi.hoisted(() => ({ assertDatesUnlocked: vi.fn() }));
vi.mock('@/lib/periods', () => periods);

const deleteEverywhere = vi.hoisted(() => vi.fn());
vi.mock('@/lib/delete-everywhere', () => ({ deleteInvoiceEverywhere: deleteEverywhere }));

import { UserFacingError } from '@/lib/errors';
import { clearRecordColumnCache } from '@/lib/accounting/columns';
import { EXPENSES, GOODS } from '@/lib/accounting/kinds';
import {
  clearDuplicate,
  deleteRecord,
  listRecordPage,
  restoreRecord,
  updateRecordFields,
  voidRecord,
} from '@/lib/accounting/records';

const GOODS_COLUMNS = [
  'id', 'status', 'is_duplicate', 'voided_at', 'voided_by', 'void_reason', 'updated_at', 'notes', 'invoice_date',
  'total_amount', 'subtotal_excl_vat', 'vat_amount', 'company_name', 'dedupe_key',
];

/** Fake DB: information_schema -> columns, SELECT * -> the record, UPDATE -> [{id}] (one row matched), anything else -> []. */
function fakeDb(columns: string[], record: Record<string, unknown> | null, extra?: (text: string) => unknown[] | undefined) {
  return async (text: string) => {
    if (text.includes('information_schema.columns')) return columns.map((column_name) => ({ column_name }));
    const custom = extra?.(text);
    if (custom) return custom;
    if (text.includes('SELECT *')) return record ? [record] : [];
    if (text.trim().startsWith('UPDATE')) return [{ id: record?.id ?? 1 }];
    return [];
  };
}

const writes = (fn: ReturnType<typeof vi.fn>) =>
  fn.mock.calls.map(([text, params]) => ({ text: String(text).replace(/\s+/g, ' ').trim(), params })).filter((c) => c.text.startsWith('UPDATE'));

const RECORD = {
  id: 7,
  status: 'success',
  invoice_date: '2026-07-14',
  total_amount: '121.00',
  subtotal_excl_vat: '100.00',
  vat_amount: '21.00',
  notes: '',
  company_name: 'Acme',
  voided_at: null,
  dedupe_key: 'k-7',
};

beforeEach(() => {
  vi.clearAllMocks();
  clearRecordColumnCache();
  periods.assertDatesUnlocked.mockResolvedValue(undefined);
  audit.recordAudit.mockResolvedValue(true);
  deleteEverywhere.mockResolvedValue({ ok: true });
});

describe('updateRecordFields', () => {
  it('writes only changed fields, checks both dates, audits old -> new', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    const outcome = await updateRecordFields(GOODS, 7, { invoice_date: '2026-10-01', total_amount: '121.00', notes: 'x' }, 'crm:ann');

    expect(outcome).toEqual({
      changes: { invoice_date: { from: '2026-07-14', to: '2026-10-01' }, notes: { from: null, to: 'x' } },
      warning: null,
    });
    expect(periods.assertDatesUnlocked).toHaveBeenCalledWith(['2026-07-14', '2026-10-01']);
    expect(writes(db.taxQuery)).toEqual([
      {
        text: 'UPDATE invoice_records SET invoice_date = $1, notes = $2, updated_at = now() WHERE id = $3 AND voided_at IS NULL RETURNING id',
        params: ['2026-10-01', 'x', 7],
      },
    ]);
    expect(audit.recordAudit).toHaveBeenCalledWith('goods', 7, 'edit', 'crm:ann', { changes: outcome.changes });
  });

  it('nothing changed: no write, no audit, no lock lookup', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    const outcome = await updateRecordFields(GOODS, 7, { total_amount: '121', company_name: 'Acme' }, 'crm:ann');
    expect(outcome.changes).toEqual({});
    expect(writes(db.taxQuery)).toEqual([]);
    expect(audit.recordAudit).not.toHaveBeenCalled();
    expect(periods.assertDatesUnlocked).not.toHaveBeenCalled();
  });

  it('saves with a warning when the total does not add up', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    const outcome = await updateRecordFields(GOODS, 7, { total_amount: '125.00' }, 'crm:ann');
    expect(outcome.warning).toContain('125.00');
    expect(writes(db.taxQuery)).toHaveLength(1);
    expect(audit.recordAudit.mock.calls[0][4]).toMatchObject({ warning: outcome.warning });
  });

  it('refuses a locked period before writing', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    periods.assertDatesUnlocked.mockRejectedValueOnce(new UserFacingError('The period 2026-Q3 is locked.', 409));
    await expect(updateRecordFields(GOODS, 7, { notes: 'x' }, 'crm:ann')).rejects.toThrow('2026-Q3 is locked');
    expect(writes(db.taxQuery)).toEqual([]);
    expect(audit.recordAudit).not.toHaveBeenCalled();
  });

  it('refuses voided and missing records', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, { ...RECORD, voided_at: new Date() }));
    await expect(updateRecordFields(GOODS, 7, { notes: 'x' }, 'a')).rejects.toThrow('is voided');
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, null));
    await expect(updateRecordFields(GOODS, 7, { notes: 'x' }, 'a')).rejects.toMatchObject({ status: 404 });
    await expect(updateRecordFields(GOODS, 0, { notes: 'x' }, 'a')).rejects.toThrow('Invalid record id');
  });
});

describe('clear duplicate / void / restore', () => {
  it('clears a duplicate and audits it', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, { ...RECORD, status: 'duplicate', is_duplicate: true }));
    await clearDuplicate(GOODS, 7, 'crm:ann');
    expect(writes(db.taxQuery)[0].text).toContain(`status = CASE WHEN status = 'duplicate' THEN 'success' ELSE status END, is_duplicate = false`);
    expect(audit.recordAudit).toHaveBeenCalledWith('goods', 7, 'clear_duplicate', 'crm:ann', {
      changes: { status: { from: 'duplicate', to: 'success' }, is_duplicate: { from: true, to: false } },
    });
  });

  it('refuses to clear a record that is not a duplicate', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    await expect(clearDuplicate(GOODS, 7, 'a')).rejects.toThrow('not marked as a duplicate');
  });

  it('void needs migration 002', async () => {
    db.bankQuery.mockImplementation(fakeDb(['id', 'status', 'invoice_date'], RECORD));
    await expect(voidRecord(EXPENSES, 7, 'dup', 'a')).rejects.toThrow('migration 002');
    expect(writes(db.bankQuery)).toEqual([]);
  });

  it('void needs a reason, writes actor and reason, audits', async () => {
    db.bankQuery.mockImplementation(fakeDb(['id', 'status', 'invoice_date', 'voided_at', 'voided_by', 'void_reason'], RECORD));
    await expect(voidRecord(EXPENSES, 7, '   ', 'a')).rejects.toThrow('Give a reason');
    await voidRecord(EXPENSES, 7, ' scanned twice ', 'crm:ann');
    expect(writes(db.bankQuery)).toEqual([
      {
        text: 'UPDATE bank_invoice_records SET voided_at = now(), voided_by = $1, void_reason = $2 WHERE id = $3 AND voided_at IS NULL RETURNING id',
        params: ['crm:ann', 'scanned twice', 7],
      },
    ]);
    expect(periods.assertDatesUnlocked).toHaveBeenCalledWith(['2026-07-14']);
    expect(audit.recordAudit).toHaveBeenCalledWith('expenses', 7, 'void', 'crm:ann', { reason: 'scanned twice' });
  });

  it('restore only a voided record', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    await expect(restoreRecord(GOODS, 7, 'a')).rejects.toThrow('not voided');
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, { ...RECORD, voided_at: '2026-08-01', voided_by: 'crm:bob', void_reason: 'x' }));
    await restoreRecord(GOODS, 7, 'crm:ann');
    expect(writes(db.taxQuery)).toHaveLength(1);
    expect(audit.recordAudit).toHaveBeenCalledWith('goods', 7, 'unvoid', 'crm:ann', { was_voided_by: 'crm:bob', was_void_reason: 'x' });
  });
});

describe('lost races (the guarded UPDATE matched no row)', () => {
  const noRowUpdated = (text: string) => (text.trim().startsWith('UPDATE') ? [] : undefined);

  it('void after someone else voided: 409, no audit', async () => {
    db.bankQuery.mockImplementation(fakeDb(['id', 'status', 'invoice_date', 'voided_at', 'voided_by', 'void_reason'], RECORD, noRowUpdated));
    await expect(voidRecord(EXPENSES, 7, 'dup', 'crm:ann')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Reload the page') });
    expect(audit.recordAudit).not.toHaveBeenCalled();
  });

  it('restore after someone else restored: 409, no audit', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, { ...RECORD, voided_at: '2026-08-01' }, noRowUpdated));
    await expect(restoreRecord(GOODS, 7, 'crm:ann')).rejects.toMatchObject({ status: 409 });
    expect(audit.recordAudit).not.toHaveBeenCalled();
  });

  it('edit of a record voided in the meantime: 409, no audit', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD, noRowUpdated));
    await expect(updateRecordFields(GOODS, 7, { notes: 'x' }, 'crm:ann')).rejects.toMatchObject({ status: 409 });
    expect(audit.recordAudit).not.toHaveBeenCalled();
  });

  it('clear duplicate that lost a race: 409, no audit', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, { ...RECORD, status: 'duplicate' }, noRowUpdated));
    await expect(clearDuplicate(GOODS, 7, 'crm:ann')).rejects.toMatchObject({ status: 409 });
    expect(audit.recordAudit).not.toHaveBeenCalled();
  });
});

describe('deleteRecord', () => {
  it('checks the lock, sends dedupe_key and actor to n8n, audits', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    await deleteRecord(GOODS, 7, 'crm:ann');
    expect(periods.assertDatesUnlocked).toHaveBeenCalledWith(['2026-07-14']);
    expect(deleteEverywhere).toHaveBeenCalledWith(7, 'current', 'k-7', 'crm:ann');
    expect(audit.recordAudit).toHaveBeenCalledWith('goods', 7, 'delete', 'crm:ann', expect.objectContaining({ invoice_date: '2026-07-14' }));
  });

  it('accounting delete v2 already audited (audit_rows >= 1): no second CRM audit row', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    deleteEverywhere.mockResolvedValueOnce({ ok: true, audit_rows: 1 });
    await deleteRecord(GOODS, 7, 'crm:ann');
    expect(deleteEverywhere).toHaveBeenCalledWith(7, 'current', 'k-7', 'crm:ann');
    expect(audit.recordAudit).not.toHaveBeenCalled();
  });

  it('v1 reply (audit_rows 0 or missing): the CRM writes the audit row', async () => {
    db.taxQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    deleteEverywhere.mockResolvedValueOnce({ ok: true, audit_rows: 0 });
    await deleteRecord(GOODS, 7, 'crm:ann');
    expect(audit.recordAudit).toHaveBeenCalledTimes(1);
  });

  it('locked: n8n is not called', async () => {
    db.bankQuery.mockImplementation(fakeDb(GOODS_COLUMNS, RECORD));
    periods.assertDatesUnlocked.mockRejectedValueOnce(new UserFacingError('locked', 409));
    await expect(deleteRecord(EXPENSES, 7, 'a')).rejects.toThrow('locked');
    expect(deleteEverywhere).not.toHaveBeenCalled();
  });

  it('404 when missing', async () => {
    db.bankQuery.mockImplementation(fakeDb(GOODS_COLUMNS, null));
    await expect(deleteRecord(EXPENSES, 7)).rejects.toMatchObject({ message: 'Expense invoice not found', status: 404 });
  });
});

describe('listRecordPage', () => {
  it('counts first, clamps the page, then loads that page', async () => {
    db.taxQuery.mockImplementation(
      fakeDb(GOODS_COLUMNS, null, (text) =>
        text.includes('bookable_count')
          ? [
              { currency: 'EUR', count: 60, bookable_count: 50, bookable_total: '10', other_total: '1' },
              { currency: 'USD', count: 10, bookable_count: 10, bookable_total: '5', other_total: '0' },
            ]
          : text.includes('LIMIT')
            ? [{ id: 1 }]
            : undefined,
      ),
    );
    const page = await listRecordPage(GOODS, {}, { page: 9, pageSize: 25 });
    expect(page.total).toBe(70);
    expect(page.page).toBe(3);
    expect(page.rows).toEqual([{ id: 1 }]);
    const listCall = db.taxQuery.mock.calls.map(([t]) => String(t)).find((t) => t.includes('LIMIT'))!;
    expect(listCall.replace(/\s+/g, ' ')).toContain('WHERE voided_at IS NULL ORDER BY invoice_date DESC NULLS LAST, created_at DESC, id DESC LIMIT 25 OFFSET 50');
  });

  it('no rows: no list query', async () => {
    db.bankQuery.mockImplementation(fakeDb(['id'], null));
    const page = await listRecordPage(EXPENSES, {}, { page: 1, pageSize: 50 });
    expect(page).toMatchObject({ total: 0, page: 1, rows: [] });
    expect(db.bankQuery.mock.calls.some(([t]) => String(t).includes('LIMIT'))).toBe(false);
  });
});
