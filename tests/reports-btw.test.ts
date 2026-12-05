import { describe, expect, it } from 'vitest';
import {
  amountOf,
  compareRateKeys,
  isCurrencyCode,
  normalizeVatRate,
  rawLineItems,
  reportCurrency,
  reportCurrencySql,
  reportMoney,
  recordNetAmount,
  splitRecordVat,
  summarizeBtw,
  vatRateLabel,
} from '@/lib/btw';

describe('normalizeVatRate', () => {
  it.each([
    ['21%', '21'],
    ['21', '21'],
    ['0.21', '21'],
    ['21,0', '21'],
    [' 21 % ', '21'],
    ['21% BTW', '21'],
    ['9%', '9'],
    ['0.09', '9'],
    ['0', '0'],
    ['0%', '0'],
    ['5,5%', '5.5'],
    [21, '21'],
    [0.21, '21'],
    [0, '0'],
    ['vrij', 'exempt'],
    ['Vrijgesteld', 'exempt'],
    ['exempt', 'exempt'],
    ['BTW verlegd', 'reverse_charge'],
    ['reverse charge', 'reverse_charge'],
    [null, 'unknown'],
    [undefined, 'unknown'],
    ['', 'unknown'],
    ['n/a', 'unknown'],
    ['21% / 9%', 'unknown'],
    ['150', 'unknown'],
    ['-21', 'unknown'],
    [Number.NaN, 'unknown'],
  ])('%j -> %s', (raw, expected) => {
    expect(normalizeVatRate(raw)).toBe(expected);
  });

  it('labels and order', () => {
    expect(vatRateLabel('21')).toBe('21%');
    expect(vatRateLabel('exempt')).toBe('Exempt');
    expect(vatRateLabel('reverse_charge')).toBe('Reverse charge');
    expect(vatRateLabel('unknown')).toBe('Unknown rate');
    expect(['unknown', '0', 'exempt', '9', '21', 'reverse_charge'].sort(compareRateKeys)).toEqual([
      '21',
      '9',
      '0',
      'exempt',
      'reverse_charge',
      'unknown',
    ]);
  });

  it('amountOf', () => {
    expect(amountOf('12.50')).toBe(12.5);
    expect(amountOf('12,50')).toBe(12.5);
    expect(amountOf('1.234,50')).toBe(1234.5);
    expect(amountOf('1,234.50')).toBe(1234.5);
    expect(amountOf('€ 9.99')).toBe(9.99);
    expect(amountOf(7)).toBe(7);
    expect(amountOf(null)).toBeNull();
    expect(amountOf('')).toBeNull();
    expect(amountOf('n/a')).toBeNull();
  });

  it('amountOf reads a single dot group as a decimal point, never as thousands', () => {
    expect(amountOf('1.125')).toBe(1.125);
    expect(amountOf(1.125)).toBe(1.125);
    expect(amountOf('12.345')).toBe(12.345);
    expect(amountOf('0.125')).toBe(0.125);
    expect(amountOf('41.325')).toBe(41.325);
    expect(amountOf('-1.125')).toBe(-1.125);
    // Thousands grouping only with a decimal comma or several groups.
    expect(amountOf('1.125,00')).toBe(1125);
    expect(amountOf('1.234.567')).toBe(1234567);
    expect(amountOf('€ 1.234,50')).toBe(1234.5);
  });

  it('rawLineItems keeps JSON numbers as numbers', () => {
    expect(rawLineItems([{ vat_rate: 21, net_amount: 41.325, vat_amount: 8.68 }])).toEqual([
      { vat_rate: 21, net: 41.325, vat: 8.68, gross: null },
    ]);
    expect(rawLineItems('{"line_items":[{"line_vat_rate":"9%","line_total":10.9}]}')).toEqual([
      { vat_rate: '9%', net: null, vat: null, gross: 10.9 },
    ]);
    expect(rawLineItems('not json')).toEqual([]);
    expect(rawLineItems(null)).toEqual([]);
  });
});

describe('report currency groups', () => {
  it('upper-cases, maps empty to EUR and keeps unrecognised values apart', () => {
    expect(reportCurrency(null)).toBe('EUR');
    expect(reportCurrency('  ')).toBe('EUR');
    expect(reportCurrency(' eur ')).toBe('EUR');
    expect(reportCurrency('€')).toBe('EUR');
    expect(reportCurrency('usd')).toBe('USD');
    expect(reportCurrency('US$')).toBe('USD');
    expect(reportCurrency('£')).toBe('GBP');
    expect(reportCurrency('$')).toBe('$');
    expect(reportCurrency('xyz1')).toBe('XYZ1');
    expect(isCurrencyCode('USD')).toBe(true);
    expect(isCurrencyCode('$')).toBe(false);
  });

  it('reportMoney never labels an unrecognised group as EUR', () => {
    expect(reportMoney('1234.5', 'eur')).toBe('EUR 1.234,50');
    expect(reportMoney(12, '$')).toBe('$ 12,00');
    expect(reportMoney(12, 'usd')).toBe('USD 12,00');
  });

  it('the SQL expression upper-cases and maps the same aliases', () => {
    const sql = reportCurrencySql('currency');
    expect(sql).toContain('upper(btrim(currency::text))');
    expect(sql).toContain("WHEN '' THEN 'EUR'");
    expect(sql).toContain("WHEN '€' THEN 'EUR'");
    expect(sql).toContain("WHEN 'US$' THEN 'USD'");
    expect(sql.startsWith('COALESCE(')).toBe(true);
    expect(sql.endsWith(", 'EUR')")).toBe(true);
  });
});

describe('splitRecordVat', () => {
  it('uses consistent line items (mixed rates)', () => {
    const split = splitRecordVat({
      vat_rate: '21%',
      subtotal_excl_vat: '200.00',
      vat_amount: '30.00',
      line_items: [
        { description: 'A', line_subtotal_excl_vat: '100', line_vat_rate: '21%', line_vat_amount: '21' },
        { description: 'B', line_subtotal_excl_vat: '100', line_vat_rate: '9%', line_vat_amount: '9' },
      ],
    });
    expect(split.source).toBe('lines');
    expect(split.parts).toEqual([
      { rate: '21', base: 100, vat: 21 },
      { rate: '9', base: 100, vat: 9 },
    ]);
  });

  it('computes missing line VAT from the rate and accepts JSON text', () => {
    const split = splitRecordVat({
      vat_amount: '21.00',
      line_items: JSON.stringify({ items: [{ net_amount: '100', vat_rate: '0.21' }, { description: 'note only' }] }),
    });
    expect(split.source).toBe('lines');
    expect(split.parts).toEqual([{ rate: '21', base: 100, vat: 21 }]);
  });

  it('JSON-number line amounts with three decimals are not read as thousands', () => {
    const lineItems = [{ vat_rate: 21, net_amount: 41.325, vat_amount: 8.68 }];
    const split = splitRecordVat({ vat_rate: '21%', subtotal_excl_vat: '41.33', vat_amount: '8.68', line_items: lineItems });
    expect(split.source).toBe('lines');
    expect(split.parts).toEqual([{ rate: '21', base: 41.325, vat: 8.68 }]);
    expect(summarizeBtw([{ currency: 'EUR', vat_amount: '8.68', line_items: lineItems }])[0].rows).toEqual([
      { rate: '21', label: '21%', base: 41.33, vat: 8.68, count: 1 },
    ]);
  });

  it('falls back to the record rate when the line VAT does not add up', () => {
    const split = splitRecordVat({
      vat_rate: '21',
      subtotal_excl_vat: '100',
      vat_amount: '21',
      line_items: [{ net_amount: '100', vat_rate: '9', vat_amount: '9' }],
    });
    expect(split).toEqual({ source: 'record', parts: [{ rate: '21', base: 100, vat: 21 }] });
  });

  it('falls back to the record rate when a line has no rate', () => {
    const split = splitRecordVat({
      vat_rate: '9%',
      subtotal_excl_vat: '50',
      vat_amount: '4.50',
      line_items: [{ net_amount: '50', vat_amount: '4.50' }],
    });
    expect(split.source).toBe('record');
    expect(split.parts).toEqual([{ rate: '9', base: 50, vat: 4.5 }]);
  });

  it('derives the base from total - VAT', () => {
    expect(splitRecordVat({ vat_rate: '21%', total_amount: '121', vat_amount: '21' }).parts).toEqual([
      { rate: '21', base: 100, vat: 21 },
    ]);
  });

  it('exempt records count with zero VAT', () => {
    expect(splitRecordVat({ vat_rate: 'vrij', total_amount: '80' })).toEqual({
      source: 'record',
      parts: [{ rate: 'exempt', base: 80, vat: 0 }],
    });
  });

  it('unknown rate keeps the record VAT', () => {
    expect(splitRecordVat({ vat_rate: null, subtotal_excl_vat: '100', vat_amount: '15' })).toEqual({
      source: 'unknown',
      parts: [{ rate: 'unknown', base: 100, vat: 15 }],
    });
  });

  it('a record rate that does not fit the amounts is unknown', () => {
    // 21% on 100 is 21, not 30: a mixed-rate invoice without line items.
    expect(splitRecordVat({ vat_rate: '21%', subtotal_excl_vat: '200', vat_amount: '30' }).source).toBe('unknown');
  });
});

describe('recordNetAmount (same rule as the P&L costs)', () => {
  it('total - VAT when both are known (includes shipping, excludes discount)', () => {
    expect(recordNetAmount({ subtotal_excl_vat: '100', vat_amount: '21', shipping_amount: '10', discount_amount: '10', total_amount: '121' })).toBe(100);
    expect(recordNetAmount({ subtotal_excl_vat: '100', vat_amount: '23.1', shipping_amount: '10', total_amount: '133.10' })).toBe(110);
  });

  it('subtotal + shipping - discount without a total or VAT', () => {
    expect(recordNetAmount({ subtotal_excl_vat: '100', shipping_amount: '7.5', discount_amount: '2.5' })).toBe(105);
    expect(recordNetAmount({ subtotal_excl_vat: '100', vat_amount: '21' })).toBe(100);
    expect(recordNetAmount({ subtotal_excl_vat: '100' })).toBe(100);
  });

  it('null when neither total - VAT nor the subtotal is known', () => {
    expect(recordNetAmount({ total_amount: '121' })).toBeNull();
    expect(recordNetAmount({ vat_amount: '21' })).toBeNull();
  });
});

describe('splitRecordVat with shipping and discount', () => {
  it('the record-level base includes shipping (taxed at the record rate)', () => {
    // 100 + 21% VAT on 110 (23.10) + shipping 10 = 133.10
    expect(
      splitRecordVat({ vat_rate: '21%', subtotal_excl_vat: '100', vat_amount: '23.10', shipping_amount: '10', total_amount: '133.10' }),
    ).toEqual({ source: 'record', parts: [{ rate: '21', base: 110, vat: 23.1 }] });
  });

  it('the record-level base excludes the discount', () => {
    // 100 - discount 10 = 90; 21% = 18.90; total 108.90
    expect(
      splitRecordVat({ vat_rate: '21', subtotal_excl_vat: '100', vat_amount: '18.90', discount_amount: '10', total_amount: '108.90' }),
    ).toEqual({ source: 'record', parts: [{ rate: '21', base: 90, vat: 18.9 }] });
    // Same without a total: subtotal + shipping - discount.
    expect(splitRecordVat({ vat_rate: '21', subtotal_excl_vat: '100', vat_amount: '18.90', discount_amount: '10' }).parts).toEqual([
      { rate: '21', base: 90, vat: 18.9 },
    ]);
  });

  it('an unknown rate keeps the same base', () => {
    expect(
      splitRecordVat({ vat_rate: null, subtotal_excl_vat: '100', vat_amount: '15', shipping_amount: '5', total_amount: '120' }),
    ).toEqual({ source: 'unknown', parts: [{ rate: 'unknown', base: 105, vat: 15 }] });
  });

  it('BTW still reconciles with the period VAT total', () => {
    const out = summarizeBtw(
      [
        { currency: 'EUR', vat_rate: '21', subtotal_excl_vat: '100', vat_amount: '23.10', shipping_amount: '10', total_amount: '133.10' },
        { currency: 'EUR', vat_rate: '9', subtotal_excl_vat: '50', vat_amount: '4.05', discount_amount: '5', total_amount: '49.05' },
      ],
      [{ currency: 'EUR', vat: '27.15' }],
    );
    expect(out[0].rows).toEqual([
      { rate: '21', label: '21%', base: 110, vat: 23.1, count: 1 },
      { rate: '9', label: '9%', base: 45, vat: 4.05, count: 1 },
    ]);
    expect(out[0].difference).toBe(0);
    expect(out[0].totalBase).toBe(155);
  });
});

describe('summarizeBtw', () => {
  const records = [
    { currency: 'EUR', vat_rate: '21%', subtotal_excl_vat: '100', vat_amount: '21' },
    { currency: 'EUR', vat_rate: '0.21', subtotal_excl_vat: '50', vat_amount: '10.50' },
    {
      currency: 'EUR',
      vat_rate: '21%',
      subtotal_excl_vat: '200',
      vat_amount: '30',
      line_items: [
        { net_amount: '100', vat_rate: '21%', vat_amount: '21' },
        { net_amount: '100', vat_rate: '9%', vat_amount: '9' },
      ],
    },
    { currency: null, vat_rate: 'vrij', subtotal_excl_vat: '40', vat_amount: '0' },
    { currency: 'EUR', vat_rate: '??', subtotal_excl_vat: '10', vat_amount: '2' },
    { currency: 'USD', vat_rate: '9', subtotal_excl_vat: '100', vat_amount: '9' },
  ];

  it('aggregates per currency and rate and reconciles', () => {
    const out = summarizeBtw(records, [
      { currency: 'EUR', vat: '63.50' },
      { currency: 'USD', vat: '9.00' },
    ]);
    expect(out.map((c) => c.currency)).toEqual(['EUR', 'USD']);
    const eur = out[0];
    expect(eur.rows).toEqual([
      { rate: '21', label: '21%', base: 250, vat: 52.5, count: 3 },
      { rate: '9', label: '9%', base: 100, vat: 9, count: 1 },
      { rate: 'exempt', label: 'Exempt', base: 40, vat: 0, count: 1 },
      { rate: 'unknown', label: 'Unknown rate', base: 10, vat: 2, count: 1 },
    ]);
    expect(eur.totalBase).toBe(400);
    expect(eur.totalVat).toBe(63.5);
    expect(eur.periodVat).toBe(63.5);
    expect(eur.difference).toBe(0);
    expect(eur.sources).toEqual({ lines: 1, record: 3, unknown: 1 });
    expect(out[1].rows).toEqual([{ rate: '9', label: '9%', base: 100, vat: 9, count: 1 }]);
  });

  it('shows a difference when the period total does not match', () => {
    const out = summarizeBtw(
      [
        {
          currency: 'EUR',
          vat_amount: '30.03',
          line_items: [
            { net_amount: '100', vat_rate: '21', vat_amount: '21' },
            { net_amount: '100', vat_rate: '9', vat_amount: '9' },
          ],
        },
      ],
      [{ currency: 'EUR', vat: '30.03' }],
    );
    expect(out[0].totalVat).toBe(30);
    expect(out[0].difference).toBe(0.03);
  });

  it('without period totals it reconciles against the records own VAT', () => {
    const out = summarizeBtw([{ currency: 'eur', vat_rate: '21', subtotal_excl_vat: '10', vat_amount: '2.10' }]);
    expect(out[0].currency).toBe('EUR');
    expect(out[0].periodVat).toBe(2.1);
    expect(out[0].difference).toBe(0);
  });

  it('keeps a currency that only appears in the period totals', () => {
    const out = summarizeBtw([], [{ currency: 'GBP', vat: '5' }]);
    expect(out).toEqual([
      expect.objectContaining({ currency: 'GBP', rows: [], totalVat: 0, periodVat: 5, difference: 5 }),
    ]);
  });

  it('rounds to cents', () => {
    const out = summarizeBtw([
      { currency: 'EUR', vat_rate: '21', subtotal_excl_vat: '0.1', vat_amount: '0.02' },
      { currency: 'EUR', vat_rate: '21', subtotal_excl_vat: '0.2', vat_amount: '0.04' },
    ]);
    expect(out[0].rows[0].base).toBe(0.3);
    expect(out[0].totalVat).toBe(0.06);
  });
});
