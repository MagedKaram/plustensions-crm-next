import { describe, expect, it } from 'vitest';

import {
  AMOUNT_INPUT_PATTERN,
  amountInputPattern,
  comparableValue,
  diffPatch,
  EDITABLE_FIELDS,
  FIELD_DEFS,
  inputValue,
  isoDateValue,
  isRecordStatus,
  parseAmountInput,
  parseFieldValue,
  parseIsoDate,
  parseRecordForm,
  totalMismatch,
  totalMismatchMessage,
} from '@/lib/accounting/fields';

const def = (name: string) => FIELD_DEFS.find((d) => d.name === name)!;
const ALL = new Set(EDITABLE_FIELDS);

describe('parseIsoDate', () => {
  it('accepts real calendar dates only', () => {
    expect(parseIsoDate('2026-02-28')).toBe('2026-02-28');
    expect(parseIsoDate(' 2024-02-29 ')).toBe('2024-02-29');
    expect(parseIsoDate('2026-02-29')).toBeNull();
    expect(parseIsoDate('2026-13-01')).toBeNull();
    expect(parseIsoDate('26-01-01')).toBeNull();
    expect(parseIsoDate('2026-1-1')).toBeNull();
    expect(parseIsoDate('1850-01-01')).toBeNull();
    expect(parseIsoDate('2026-01-01T00:00')).toBeNull();
  });
});

describe('parseAmountInput', () => {
  it.each([
    ['1234,5', '1234.50'],
    ['1234.50', '1234.50'],
    ['12', '12.00'],
    ['-12,3', '-12.30'],
    [' 0,00 ', '0.00'],
    ['-0', '0.00'],
    ['007,1', '7.10'],
    ['1 234,50', '1234.50'],
    ['9999999999.99', '9999999999.99'],
  ])('%s -> %s', (raw, expected) => {
    expect(parseAmountInput(raw)).toBe(expected);
  });

  it('empty is null', () => {
    expect(parseAmountInput('')).toBeNull();
    expect(parseAmountInput('   ')).toBeNull();
  });

  it.each(['1.234,50', '1,234.50', '12,345', '€12', 'abc', '1e3', '12.', '.5', '12345678901', '--1'])('refuses %s', (raw) => {
    expect(parseAmountInput(raw)).toBeUndefined();
  });
});

describe('parseFieldValue', () => {
  it('currency: 3 letters, upper-cased', () => {
    expect(parseFieldValue(def('currency'), 'usd')).toEqual({ ok: true, value: 'USD' });
    expect(parseFieldValue(def('currency'), '')).toEqual({ ok: true, value: null });
    expect(parseFieldValue(def('currency'), 'EURO')).toMatchObject({ ok: false });
    expect(parseFieldValue(def('currency'), '€')).toMatchObject({ ok: false });
  });

  it('status: whitelist only', () => {
    expect(parseFieldValue(def('status'), 'manual_review')).toEqual({ ok: true, value: 'manual_review' });
    expect(parseFieldValue(def('status'), 'paid')).toMatchObject({ ok: false });
    expect(parseFieldValue(def('status'), '')).toMatchObject({ ok: false });
    expect(isRecordStatus('duplicate')).toBe(true);
    expect(isRecordStatus('DUPLICATE')).toBe(false);
  });

  it('text: trimmed, empty -> null, max length', () => {
    expect(parseFieldValue(def('company_name'), '  Acme  ')).toEqual({ ok: true, value: 'Acme' });
    expect(parseFieldValue(def('company_name'), ' ')).toEqual({ ok: true, value: null });
    expect(parseFieldValue(def('vat_number'), 'x'.repeat(51))).toMatchObject({ ok: false });
  });

  it('long text keeps empty as empty string (as before)', () => {
    expect(parseFieldValue(def('notes'), '')).toEqual({ ok: true, value: '' });
    expect(parseFieldValue(def('notes'), 'x'.repeat(5001))).toMatchObject({ ok: false });
  });

  it('date errors name the field', () => {
    expect(parseFieldValue(def('invoice_date'), '31-12-2026')).toEqual({
      ok: false,
      error: 'Invoice date must be a date as YYYY-MM-DD.',
    });
  });
});

describe('parseRecordForm', () => {
  const form = (values: Record<string, string>) => (name: string) => (name in values ? values[name] : null);

  it('only fields sent by the form and present in the table', () => {
    const columns = new Set(['status', 'notes', 'total_amount', 'currency']);
    const { patch, errors } = parseRecordForm(
      form({ status: 'success', total_amount: '10,5', review_reason: 'x', company_name: 'A' }),
      columns,
    );
    expect(errors).toEqual([]);
    expect(patch).toEqual({ total_amount: '10.50', status: 'success' });
  });

  it('collects every error', () => {
    const { patch, errors } = parseRecordForm(
      form({ invoice_date: 'x', total_amount: '1,2,3', currency: 'EUR', status: 'nope' }),
      ALL,
    );
    expect(errors).toHaveLength(3);
    expect(patch).toEqual({ currency: 'EUR' });
  });
});

describe('change detection', () => {
  const record = {
    invoice_date: new Date(2026, 6, 1),
    total_amount: '121.00',
    currency: 'eur',
    notes: null,
    company_name: 'Acme',
  };

  it('compares dates by calendar day, amounts by value, empty = null', () => {
    expect(
      diffPatch(record, { invoice_date: '2026-07-01', total_amount: '121.00', currency: 'EUR', notes: '', company_name: 'Acme' }),
    ).toEqual({});
  });

  it('reports old -> new of changed fields only', () => {
    expect(diffPatch(record, { invoice_date: '2026-07-02', total_amount: '120.00', company_name: 'Acme' })).toEqual({
      invoice_date: { from: '2026-07-01', to: '2026-07-02' },
      total_amount: { from: '121.00', to: '120.00' },
    });
    expect(diffPatch(record, { notes: 'hello' })).toEqual({ notes: { from: null, to: 'hello' } });
    expect(diffPatch(record, { company_name: null })).toEqual({ company_name: { from: 'Acme', to: null } });
  });

  it('isoDateValue uses local date parts and keeps text', () => {
    expect(isoDateValue(new Date(2026, 0, 31))).toBe('2026-01-31');
    expect(isoDateValue('2026-01-31T22:00:00Z')).toBe('2026-01-31');
    expect(isoDateValue(null)).toBeNull();
    expect(comparableValue(def('total_amount'), 5)).toBe('5.00');
    expect(inputValue(def('invoice_date'), new Date(2026, 1, 3))).toBe('2026-02-03');
    expect(inputValue(def('total_amount'), null)).toBe('');
  });
});

describe('totalMismatch', () => {
  it('null when it adds up within 0.02', () => {
    expect(totalMismatch({ subtotal_excl_vat: '100', vat_amount: '21', total_amount: '121' })).toBeNull();
    expect(
      totalMismatch({ subtotal_excl_vat: '100', vat_amount: '21', shipping_amount: '5', discount_amount: '10', total_amount: '116.02' }),
    ).toBeNull();
    expect(totalMismatch({ subtotal_excl_vat: '0.1', vat_amount: '0.2', total_amount: '0.3' })).toBeNull();
  });

  it('null when subtotal or total is missing (cannot check)', () => {
    expect(totalMismatch({ vat_amount: '21', total_amount: '121' })).toBeNull();
    expect(totalMismatch({ subtotal_excl_vat: '100', total_amount: null })).toBeNull();
  });

  it('reports the difference beyond the tolerance', () => {
    const check = totalMismatch({ subtotal_excl_vat: '100', vat_amount: '21', total_amount: '121.03' });
    expect(check).toEqual({ expected: 121, total: 121.03, difference: 0.03 });
    expect(totalMismatchMessage(check!)).toContain('121.03');
    expect(totalMismatch({ subtotal_excl_vat: '100', total_amount: '121' })).toEqual({
      expected: 100,
      total: 121,
      difference: 21,
    });
  });
});

describe('parseRecordForm with the stored record (untouched fields)', () => {
  const cols = new Set(['status', 'notes', 'total_amount', 'invoice_date']);
  const stored = { status: 'failed', notes: 'old', total_amount: '12.345', invoice_date: new Date(2026, 6, 1) };
  const getter = (values: Record<string, string>) => (name: string) => (name in values ? values[name] : null);

  it('an untouched odd amount is neither validated nor written', () => {
    const { patch, errors } = parseRecordForm(getter({ total_amount: '12.345', notes: 'new', invoice_date: '2026-07-01' }), cols, stored);
    expect(errors).toEqual([]);
    expect(patch).toEqual({ notes: 'new' });
  });

  it('a changed odd amount is still validated', () => {
    const { errors } = parseRecordForm(getter({ total_amount: '12.3456' }), cols, stored);
    expect(errors[0]).toContain('at most 2 decimals');
  });

  it('empty status = keep the current one, never a silent change to success', () => {
    expect(parseRecordForm(getter({ status: '' }), cols, stored).patch).toEqual({});
    expect(parseRecordForm(getter({ status: '' }), cols).patch).toEqual({});
    expect(parseRecordForm(getter({ status: 'success' }), cols, stored).patch).toEqual({ status: 'success' });
  });

  it('without the record every sent field is parsed (old behaviour)', () => {
    expect(parseRecordForm(getter({ notes: 'old' }), cols).patch).toEqual({ notes: 'old' });
  });
});

describe('amountInputPattern', () => {
  it('keeps the browser pattern unless the pre-filled value breaks it', () => {
    expect(amountInputPattern('')).toBe(AMOUNT_INPUT_PATTERN);
    expect(amountInputPattern('1234.50')).toBe(AMOUNT_INPUT_PATTERN);
    expect(amountInputPattern('-12,5')).toBe(AMOUNT_INPUT_PATTERN);
    expect(amountInputPattern('12.345')).toBeUndefined();
    expect(amountInputPattern('n/a')).toBeUndefined();
  });
});
