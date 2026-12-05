import { describe, expect, it } from 'vitest';
import {
  buildCostSql,
  costNetSql,
  buildRevenueSql,
  buildUndatedRevenueSql,
  invoiceRevenueColumns,
  mergePnl,
  parsePnlBasis,
  parsePnlGranularity,
  parsePnlYear,
  pnlCsvLines,
  revenueDateSql,
  summarizeUndatedRevenue,
  undatedRevenueText,
  type CostMonthRow,
  type RevenueMonthRow,
} from '@/lib/pnl';
import { recordNetAmount } from '@/lib/btw';
import { excelNlAmount, excelNlCell } from '@/lib/csv';

const ALL = invoiceRevenueColumns(
  new Set(['invoice_date', 'sent_at', 'paid_at', 'currency', 'subtotal_excl_vat', 'vat_amount']),
);
const BEFORE_002 = invoiceRevenueColumns(new Set(['invoice_date', 'sent_at', 'paid_at', 'currency']));

function rev(month: string, currency: string | null, fields: Partial<RevenueMonthRow> = {}): RevenueMonthRow {
  return {
    month,
    currency,
    invoice_count: '0',
    revenue_excl: '0',
    output_vat: '0',
    revenue_unknown: '0',
    unknown_count: '0',
    ...fields,
  };
}

function cost(month: string, currency: string | null, fields: Partial<CostMonthRow> = {}): CostMonthRow {
  return {
    month,
    currency,
    record_count: '1',
    net: '0',
    flagged_amount: '0',
    flagged_count: '0',
    input_vat: '0',
    ...fields,
  };
}

describe('parsers', () => {
  it('basis, granularity and year', () => {
    expect(parsePnlBasis('paid')).toBe('paid');
    expect(parsePnlBasis('x')).toBe('invoiced');
    expect(parsePnlGranularity('month')).toBe('month');
    expect(parsePnlGranularity(undefined)).toBe('quarter');
    expect(parsePnlYear('2025', '2026-12-05')).toBe(2025);
    expect(parsePnlYear(['2024'], '2026-12-05')).toBe(2024);
    expect(parsePnlYear('1999', '2026-12-05')).toBe(2026);
    expect(parsePnlYear(undefined, '2026-12-05')).toBe(2026);
    expect(parsePnlYear('20x5', '2026-12-05')).toBe(2026);
  });
});

describe('revenue SQL', () => {
  it('invoiced basis: invoice_date, else the Amsterdam day of sent_at; no sending/failed', () => {
    expect(revenueDateSql(ALL, 'invoiced')).toBe(
      "COALESCE(invoice_date::date, (sent_at AT TIME ZONE 'Europe/Amsterdam')::date)",
    );
    const sql = buildRevenueSql(ALL, 'invoiced')!;
    expect(sql).toContain("COALESCE(status, '') NOT IN ('sending', 'failed')");
    expect(sql).toContain('subtotal_excl_vat AS subtotal');
    expect(sql).toContain('vat_amount AS vat');
    expect(sql).toContain('d >= $1::date AND d < $2::date');
  });

  it('paid basis: status paid by paid_at', () => {
    const sql = buildRevenueSql(ALL, 'paid')!;
    expect(sql).toContain("(paid_at AT TIME ZONE 'Europe/Amsterdam')::date AS d");
    expect(sql).toContain("WHERE status = 'paid'");
  });

  it('before migration 002 every invoice is VAT unknown', () => {
    const sql = buildRevenueSql(BEFORE_002, 'invoiced')!;
    expect(sql).toContain('NULL::numeric AS subtotal');
    expect(sql).toContain('NULL::numeric AS vat');
  });

  it('missing date columns give no query', () => {
    expect(buildRevenueSql(invoiceRevenueColumns(new Set(['invoice_date'])), 'paid')).toBeNull();
    expect(buildRevenueSql(invoiceRevenueColumns(new Set()), 'invoiced')).toBeNull();
    expect(revenueDateSql(invoiceRevenueColumns(new Set(['sent_at'])), 'invoiced')).toBe(
      "(sent_at AT TIME ZONE 'Europe/Amsterdam')::date",
    );
    expect(buildRevenueSql(invoiceRevenueColumns(new Set(['invoice_date'])), 'invoiced')).toContain("'EUR' AS currency");
  });
});

describe('undated revenue', () => {
  it('paid basis: paid invoices without paid_at are counted separately', () => {
    const sql = buildUndatedRevenueSql(ALL, 'paid')!;
    expect(sql).toContain("WHERE status = 'paid' AND ((paid_at AT TIME ZONE 'Europe/Amsterdam')::date) IS NULL");
    expect(sql).toContain('SUM(total)');
    expect(sql).not.toContain('$1');
    expect(sql).toContain('upper(btrim(currency::text))');
  });

  it('invoiced basis: neither invoice_date nor sent_at', () => {
    const sql = buildUndatedRevenueSql(ALL, 'invoiced')!;
    expect(sql).toContain(
      "COALESCE(status, '') NOT IN ('sending', 'failed') AND (COALESCE(invoice_date::date, (sent_at AT TIME ZONE 'Europe/Amsterdam')::date)) IS NULL",
    );
    expect(buildUndatedRevenueSql(invoiceRevenueColumns(new Set(['invoice_date'])), 'paid')).toBeNull();
  });

  it('summarises per currency group and words the warning per basis', () => {
    expect(
      summarizeUndatedRevenue([
        { currency: 'eur', invoice_count: '2', total: '100.10' },
        { currency: null, invoice_count: '1', total: '20' },
        { currency: '$', invoice_count: '1', total: '5' },
        { currency: 'USD', invoice_count: '0', total: '0' },
      ]),
    ).toEqual([
      { currency: 'EUR', count: 3, total: 120.1 },
      { currency: '$', count: 1, total: 5 },
    ]);
    expect(undatedRevenueText('paid', 12)).toBe('12 paid invoices have no payment date and are not in this P&L');
    expect(undatedRevenueText('paid', 1)).toBe('1 paid invoice has no payment date and is not in this P&L');
    expect(undatedRevenueText('invoiced', 2)).toContain('neither an invoice date nor a sent date');
  });
});

describe('cost SQL', () => {
  it('bookable rows only, excl. VAT with fallbacks', () => {
    const goods = buildCostSql('invoice_records', new Set(['status', 'is_duplicate', 'voided_at']));
    expect(goods).toContain('FROM invoice_records');
    expect(goods).toContain("status IS DISTINCT FROM 'duplicate'");
    expect(goods).toContain("status IS DISTINCT FROM 'manual_review'");
    expect(goods).toContain('COALESCE(is_duplicate, false) = false');
    expect(goods).toContain('voided_at IS NULL');
    expect(goods).toContain('THEN total_amount - vat_amount');

    const expenses = buildCostSql('bank_invoice_records', new Set(['status']));
    expect(expenses).not.toContain('is_duplicate');
    expect(expenses).not.toContain('voided_at');
  });
});

describe('costNetSql', () => {
  const WITH_EXTRAS = new Set(['status', 'shipping_amount', 'discount_amount']);

  it('total - VAT first, else subtotal + shipping - discount, else the total', () => {
    const sql = costNetSql(WITH_EXTRAS).replace(/\s+/g, ' ');
    expect(sql).toBe(
      'CASE WHEN total_amount IS NOT NULL AND vat_amount IS NOT NULL THEN total_amount - vat_amount ' +
        'WHEN subtotal_excl_vat IS NOT NULL THEN subtotal_excl_vat + COALESCE(shipping_amount, 0) - COALESCE(discount_amount, 0) ' +
        'ELSE total_amount END',
    );
    expect(buildCostSql('invoice_records', WITH_EXTRAS)).toContain('COALESCE(SUM(CASE');
  });

  it('only references shipping / discount when the table has them', () => {
    const sql = costNetSql(new Set(['status']));
    expect(sql).not.toContain('shipping_amount');
    expect(sql).not.toContain('discount_amount');
    expect(sql.replace(/\s+/g, ' ')).toContain('THEN subtotal_excl_vat ELSE total_amount');
    expect(costNetSql(new Set(['shipping_amount']))).not.toContain('discount_amount');
  });

  it('agrees with the BTW base (recordNetAmount) on shipping and discount', () => {
    // subtotal 100 + VAT 22.05 (21% of 105) + shipping 5 - discount 0 = 127.05; total 127.05.
    const withShipping = { subtotal_excl_vat: '100', vat_amount: '22.05', shipping_amount: '5', total_amount: '127.05' };
    expect(recordNetAmount(withShipping)).toBe(105);
    // No total: subtotal + shipping - discount.
    expect(recordNetAmount({ subtotal_excl_vat: '100', vat_amount: '18.9', shipping_amount: '5', discount_amount: '15' })).toBe(90);
  });
});

describe('mergePnl', () => {
  it('merges three sources per currency into quarters with a year total', () => {
    const out = mergePnl({
      year: 2026,
      granularity: 'quarter',
      revenue: [
        rev('2026-01', 'EUR', { invoice_count: '2', revenue_excl: '1000', output_vat: '210' }),
        rev('2026-02', 'EUR', { invoice_count: '1', revenue_unknown: '121', unknown_count: '1' }),
        rev('2026-11', 'USD', { invoice_count: '1', revenue_excl: '500', output_vat: '0' }),
        rev('2025-12', 'EUR', { invoice_count: '9', revenue_excl: '9999' }), // other year: ignored
      ],
      goods: [cost('2026-03', null, { net: '300', input_vat: '63' })],
      expenses: [
        cost('2026-01', 'EUR', { net: '100', input_vat: '21' }),
        cost('2026-05', 'eur', { net: '50', flagged_amount: '50', flagged_count: '1', input_vat: '0' }),
      ],
    });

    expect(out.map((c) => c.currency)).toEqual(['EUR', 'USD']);
    const eur = out[0];
    expect(eur.periods.map((p) => p.key)).toEqual(['2026-Q1', '2026-Q2', '2026-Q3', '2026-Q4']);

    const q1 = eur.periods[0];
    expect(q1).toMatchObject({
      invoiceCount: 3,
      revenueExcl: 1000,
      revenueVatUnknown: 121,
      revenueVatUnknownCount: 1,
      goods: 300,
      expenses: 100,
      costs: 400,
      result: 721,
      outputVat: 210,
      inputVat: 84,
      vatPosition: 126,
    });

    const q2 = eur.periods[1];
    expect(q2).toMatchObject({ expenses: 50, costsVatUnknown: 50, costsVatUnknownCount: 1, result: -50 });
    expect(eur.periods[2]).toMatchObject({ costs: 0, result: 0, invoiceCount: 0 });

    expect(eur.total).toMatchObject({
      key: '2026',
      label: 'Total 2026',
      revenueExcl: 1000,
      costs: 450,
      result: 671,
      vatPosition: 126,
    });

    const usd = out[1];
    expect(usd.periods[3]).toMatchObject({ revenueExcl: 500, result: 500 });
    expect(usd.total.costs).toBe(0);
  });

  it('months granularity and the paid basis rows are bucketed the same way', () => {
    const out = mergePnl({
      year: 2026,
      granularity: 'month',
      revenue: [rev('2026-12', 'EUR', { invoice_count: '1', revenue_excl: '10.10', output_vat: '2.12' })],
      goods: [cost('2026-12', 'EUR', { net: '0.1' }), cost('2026-12', 'EUR', { net: '0.2' })],
      expenses: [],
    });
    expect(out[0].periods).toHaveLength(12);
    expect(out[0].periods[11]).toMatchObject({ key: '2026-12', costs: 0.3, result: 9.8 });
  });

  it('never folds unrecognised currency values into EUR', () => {
    const out = mergePnl({
      year: 2026,
      granularity: 'quarter',
      revenue: [
        rev('2026-01', 'EUR', { invoice_count: '1', revenue_excl: '100' }),
        rev('2026-01', '$', { invoice_count: '1', revenue_excl: '40' }),
        rev('2026-01', 'US$', { invoice_count: '1', revenue_excl: '7' }),
      ],
      goods: [cost('2026-02', '€', { net: '10' }), cost('2026-02', ' eur', { net: '5' })],
      expenses: [cost('2026-02', '£', { net: '3' })],
    });
    expect(out.map((c) => c.currency)).toEqual(['EUR', '$', 'GBP', 'USD']);
    expect(out[0].total).toMatchObject({ revenueExcl: 100, goods: 15, result: 85 });
    expect(out[1].total).toMatchObject({ revenueExcl: 40, costs: 0 });
    expect(out[2].total).toMatchObject({ expenses: 3, result: -3 });
    expect(out[3].total).toMatchObject({ revenueExcl: 7 });
  });

  it('no data: no currencies', () => {
    expect(mergePnl({ year: 2026, granularity: 'quarter', revenue: [], goods: [], expenses: [] })).toEqual([]);
  });

  it('CSV lines (Dutch Excel cells)', () => {
    const currencies = mergePnl({
      year: 2026,
      granularity: 'quarter',
      revenue: [rev('2026-01', 'EUR', { invoice_count: '1', revenue_excl: '1234.5', output_vat: '259.25' })],
      goods: [],
      expenses: [],
    });
    const lines = pnlCsvLines({ currencies }, { separator: ';', text: excelNlCell, amount: excelNlAmount });
    expect(lines).toHaveLength(1 + 5);
    expect(lines[0].split(';')[0]).toBe('Currency');
    expect(lines[1]).toBe('EUR;Q1 2026;1;1234,50;0,00;0;0,00;0,00;0,00;0,00;0;1234,50;259,25;0,00;259,25');
    expect(lines[5].startsWith('EUR;Total 2026;1;1234,50')).toBe(true);
  });

  it('CSV lists invoices without a date for the basis after the table', () => {
    const lines = pnlCsvLines(
      { currencies: [], basis: 'paid', undatedRevenue: [{ currency: 'EUR', count: 12, total: 1500.5 }] },
      { separator: ';', text: excelNlCell, amount: excelNlAmount },
    );
    expect(lines).toHaveLength(1 + 4);
    expect(lines[1]).toBe('');
    expect(lines[2]).toContain('12 paid invoices have no payment date');
    expect(lines[4]).toBe('EUR;12;1500,50');
  });
});
