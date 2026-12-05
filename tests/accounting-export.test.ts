// Goods / Expenses CSV export: filter parsing, links, file names, CSV text, and the shared route
// handler's permission checks (session and records mocked).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ requirePermission: vi.fn(), actorFor: vi.fn() }));
vi.mock('@/lib/session-server', () => session);

const records = vi.hoisted(() => ({ getExportRows: vi.fn() }));
vi.mock('@/lib/accounting/records', () => records);
vi.mock('@/lib/accounting/db', () => ({ taxQuery: vi.fn(), bankQuery: vi.fn() }));

import { NextRequest } from 'next/server';

import { UserFacingError } from '@/lib/errors';
import { exportCsv, exportFileName, exportQueryString, isFlagOn, readExportFilters } from '@/lib/accounting/export';
import { handleAccountingExport } from '@/lib/accounting/export-route';
import { EXPENSES, GOODS } from '@/lib/accounting/kinds';
import { EXPORT_COLUMNS } from '@/lib/accounting/sql';

const params = (query: string) => new URLSearchParams(query);

describe('export filters', () => {
  it('defaults: bookable, no flags', () => {
    expect(readExportFilters(params(''))).toEqual({
      q: '',
      status: '',
      from: '',
      to: '',
      undated: false,
      voided: false,
      include: 'bookable',
    });
  });

  it('reads every filter', () => {
    expect(readExportFilters(params('q=acme&status=success&from=2026-01-01&to=2026-03-31&undated=1&voided=true&include=all'))).toEqual({
      q: 'acme',
      status: 'success',
      from: '2026-01-01',
      to: '2026-03-31',
      undated: true,
      voided: true,
      include: 'all',
    });
  });

  it('rejects bad dates and ranges', () => {
    expect(() => readExportFilters(params('from=2026-02-30'))).toThrow(UserFacingError);
    expect(() => readExportFilters(params('from=2026-03-01&to=2026-02-01'))).toThrow('From date is after To date.');
  });

  it('flags', () => {
    expect(isFlagOn('1')).toBe(true);
    expect(isFlagOn(' ON ')).toBe(true);
    expect(isFlagOn('0')).toBe(false);
    expect(isFlagOn(null)).toBe(false);
  });

  it('link query strings round-trip', () => {
    const filters = { q: 'a b', status: 'success', from: '2026-01-01', to: '', undated: true, voided: false, include: 'all' as const };
    const query = exportQueryString(filters);
    expect(query).toBe('q=a+b&status=success&from=2026-01-01&undated=1&include=all');
    expect(readExportFilters(params(query))).toEqual({ ...filters, to: '' });
    expect(exportQueryString({ include: 'bookable' }, true)).toBe('iban=full');
    expect(exportQueryString({})).toBe('');
  });

  it('file names', () => {
    const base = readExportFilters(params(''));
    expect(exportFileName('goods', base)).toBe('tax_invoice_records.csv');
    expect(exportFileName('expenses', { ...base, from: '2026-01-01', include: 'all', undated: true })).toBe(
      'expense_invoice_records_2026-01-01_end_undated_all.csv',
    );
    // Voided rows are only in the file with include=all; the name says so.
    expect(exportFileName('goods', { ...base, include: 'all', voided: true })).toBe('tax_invoice_records_all_incl_voided.csv');
    expect(exportFileName('goods', { ...base, voided: true })).toBe('tax_invoice_records.csv');
  });
});

describe('CSV text', () => {
  it('keeps the header and masks IBANs unless full', () => {
    const rows = [{ company_name: '=HYPERLINK("x")', iban: 'NL91ABNA0417164300', total_amount: '12.50', notes: 'a,b' }];
    const masked = exportCsv(rows, false).split('\n');
    expect(masked[0]).toBe(EXPORT_COLUMNS.join(','));
    expect(masked[1]).toContain('NL91 **** **** **** 4300');
    expect(masked[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(masked[1]).toContain(',12.50,');
    expect(masked[1]).toContain('"a,b"');
    expect(exportCsv(rows, true)).toContain('NL91ABNA0417164300');
  });
});

describe('route handler', () => {
  const request = (path: string) => new NextRequest(new URL(path, 'http://localhost'));

  beforeEach(() => {
    vi.clearAllMocks();
    session.requirePermission.mockResolvedValue({ username: 'ann', role: 'accountant' });
    records.getExportRows.mockResolvedValue([{ company_name: 'Acme', iban: 'NL91ABNA0417164300' }]);
  });

  it('needs accounting.export', async () => {
    session.requirePermission.mockRejectedValueOnce(new UserFacingError('You do not have permission to do this.', 403));
    const res = await handleAccountingExport('goods', request('/api/tax/export'));
    expect(res.status).toBe(403);
    expect(records.getExportRows).not.toHaveBeenCalled();
  });

  it('full IBAN needs accounting.export_full_iban too (403 otherwise)', async () => {
    session.requirePermission.mockImplementation(async (p: string) => {
      if (p === 'accounting.export_full_iban') throw new UserFacingError('You do not have permission to do this.', 403);
      return { username: 'x', role: 'operator' };
    });
    const res = await handleAccountingExport('expenses', request('/api/bank/export?iban=full'));
    expect(res.status).toBe(403);
    expect(session.requirePermission.mock.calls.map(([p]) => p)).toEqual(['accounting.export', 'accounting.export_full_iban']);
  });

  it('expenses export: filters passed through, CSV with a per-kind file name', async () => {
    const res = await handleAccountingExport('expenses', request('/api/bank/export?status=success&undated=1'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="expense_invoice_records_undated.csv"');
    expect(records.getExportRows).toHaveBeenCalledWith(EXPENSES, expect.objectContaining({ status: 'success', undated: true, include: 'bookable' }));
    expect(await res.text()).toContain('NL91 **** **** **** 4300');
  });

  it('goods export with full IBAN', async () => {
    const res = await handleAccountingExport('goods', request('/api/tax/export?iban=full&include=all'));
    expect(res.status).toBe(200);
    expect(records.getExportRows).toHaveBeenCalledWith(GOODS, expect.objectContaining({ include: 'all' }));
    expect(await res.text()).toContain('NL91ABNA0417164300');
  });

  it('bad filters are a 400 with the message', async () => {
    const res = await handleAccountingExport('goods', request('/api/tax/export?from=nope'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'From must be a date as YYYY-MM-DD.' });
  });
});
