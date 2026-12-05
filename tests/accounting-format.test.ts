// Shared formatting for Goods and Expenses. parseLineItems is compared with the old copies from
// lib/tax.ts / lib/bank.ts. Money and calendar dates now come from lib/format (no local copies).

import { describe, expect, it } from 'vitest';

import { barWidthsByCurrency, displayValue, listTotalsText, parseLineItems } from '@/lib/accounting/format';
import * as tax from '@/lib/tax';
import * as bank from '@/lib/bank';

// Old parseLineItems (identical in lib/tax.ts and lib/bank.ts)
function oldParseLineItems(value: unknown) {
  if (value == null) return [];
  let data: unknown = value;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return [
        {
          item_order: 1,
          description: String(value),
          quantity: '',
          unit_price: '',
          vat_rate: '',
          net_amount: '',
          vat_amount: '',
          gross_amount: '',
        },
      ];
    }
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    data = (obj.items as unknown) || (obj.line_items as unknown) || [obj];
  }
  if (!Array.isArray(data)) return [];
  return data.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      return {
        item_order: idx + 1,
        description: String(item),
        quantity: '',
        unit_price: '',
        vat_rate: '',
        net_amount: '',
        vat_amount: '',
        gross_amount: '',
      };
    }
    const it = item as Record<string, unknown>;
    const pick = (...keys: string[]) => {
      for (const k of keys) {
        const v = it[k];
        if (v !== undefined && v !== null && v !== '') return String(v);
      }
      return '';
    };
    return {
      item_order: (it.item_order as number) || (it.order as number) || idx + 1,
      description: pick('item_description', 'description', 'name'),
      quantity: pick('quantity', 'qty'),
      unit_price: pick('unit_price', 'price'),
      vat_rate: pick('line_vat_rate', 'vat_rate'),
      net_amount: pick('line_subtotal_excl_vat', 'net_amount', 'subtotal_excl_vat'),
      vat_amount: pick('line_vat_amount', 'vat_amount'),
      gross_amount: pick('line_total', 'gross_amount', 'total'),
    };
  });
}

describe('no local money / date copies', () => {
  it('lib/tax and lib/bank re-export only parseLineItems from the shared module', () => {
    expect(tax.parseLineItems).toBe(parseLineItems);
    expect(bank.parseLineItems).toBe(parseLineItems);
    expect('money' in tax).toBe(false);
    expect('money' in bank).toBe(false);
    expect('fmtDate' in tax).toBe(false);
    expect('CURRENCY' in bank).toBe(false);
  });
});

describe('displayValue', () => {
  it('is the old detail-page val(), dates as a calendar day', () => {
    // node-pg parses a DATE as local midnight: the local parts are the day, in any process TZ.
    const row = { a: null, b: '', c: new Date(2026, 6, 1), d: 12, e: 'x', f: 0, g: false };
    expect(displayValue(row, 'a')).toBe('—');
    expect(displayValue(row, 'b')).toBe('—');
    expect(displayValue(row, 'missing')).toBe('—');
    expect(displayValue(row, 'c')).toBe('01-07-2026');
    expect(displayValue(row, 'd')).toBe('12');
    expect(displayValue(row, 'e')).toBe('x');
    expect(displayValue(row, 'f')).toBe('0');
    expect(displayValue(row, 'g')).toBe('false');
  });
});

describe('barWidthsByCurrency', () => {
  it('scales each bar against the largest value of its own currency', () => {
    const rows = [
      { currency: 'EUR', total: '1000' },
      { currency: 'USD', total: '50' },
      { currency: 'EUR', total: '250.00' },
      { currency: null, total: 500 },
      { currency: 'usd', total: 25 },
    ];
    expect(barWidthsByCurrency(rows)).toEqual([100, 100, 25, 50, 50]);
  });

  it('zero, negative and invalid totals give 0 (no division by zero)', () => {
    expect(barWidthsByCurrency([{ currency: 'EUR', total: 0 }, { currency: 'EUR', total: -5 }, { currency: 'GBP', total: 'x' }])).toEqual([0, 0, 0]);
    expect(barWidthsByCurrency([])).toEqual([]);
  });
});

describe('parseLineItems', () => {
  const inputs: unknown[] = [
    null,
    undefined,
    'not json',
    '[]',
    '"just a string"',
    '42',
    JSON.stringify([{ item_description: 'Bolt', qty: 2, price: '1.50', line_vat_rate: '21%', line_total: 3.63 }]),
    [{ description: 'Nut', quantity: '', unit_price: null, vat_rate: 9, net_amount: 1, vat_amount: 0.09, gross_amount: 1.09 }],
    { items: [{ name: 'A', order: 3 }, 'loose text', null] },
    { line_items: [{ item_order: 5, subtotal_excl_vat: '10', total: '12.1' }] },
    { description: 'single object' },
    { items: [] },
    7,
  ];

  it.each(inputs)('same rows as before for %j', (value) => {
    expect(parseLineItems(value)).toEqual(oldParseLineItems(value));
  });
});

describe('listTotalsText', () => {
  const row = (currency: string, b: [number, string], o: [number, string], v: [number, string]) => ({
    currency,
    bookable_count: b[0],
    bookable_total: b[1],
    other_count: o[0],
    other_total: o[1],
    voided_count: v[0],
    voided_total: v[1],
  });

  it('bookable: per currency, other and voided named apart', () => {
    const rows = [row('EUR', [2, '100.00'], [1, '50.00'], [1, '999.00']), row('USD', [1, '10.00'], [0, '0'], [0, '0'])];
    expect(listTotalsText(rows, 5, 'bookable')).toBe(
      '5 record(s) match. Bookable total (3): EUR 100,00 · USD 10,00. Not counted: 1 duplicate / manual review record(s) (EUR 50,00 · USD 0,00). Voided, never counted: 1 record(s) (EUR 999,00 · USD 0,00).',
    );
  });

  it('include=all adds duplicates / manual review but never voided amounts', () => {
    const rows = [row('EUR', [2, '100.00'], [1, '50.00'], [1, '999.00'])];
    const text = listTotalsText(rows, 4, 'all');
    expect(text).toContain('Total incl. duplicates / manual review (3): EUR 150,00.');
    expect(text).toContain('Of these, 1 are duplicates / manual review (EUR 50,00).');
    expect(text).toContain('Voided, never counted: 1 record(s) (EUR 999,00).');
    expect(text).not.toContain('1.149');
  });

  it('nothing matched', () => {
    expect(listTotalsText([], 0, 'bookable')).toBe('0 record(s) match. Bookable total (0): EUR 0,00.');
  });
});
