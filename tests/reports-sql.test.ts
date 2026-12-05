import { describe, expect, it } from 'vitest';
import { reportCurrencySql } from '@/lib/btw';
import { CURRENCY_SQL, buildReportSql } from '@/lib/reports';

const GOODS_COLUMNS = new Set(['id', 'status', 'is_duplicate', 'voided_at', 'invoice_date']);
const GOODS_BEFORE_002 = new Set(['id', 'status', 'is_duplicate', 'invoice_date']);
const EXPENSE_COLUMNS = new Set(['id', 'status', 'invoice_date']);

describe('report SQL include modes', () => {
  it('bookable (default) filters duplicates, manual review and voided rows in every totals query', () => {
    const sql = buildReportSql('invoice_records', GOODS_COLUMNS, 'bookable');
    const bookable =
      "(status IS DISTINCT FROM 'duplicate' AND status IS DISTINCT FROM 'manual_review' AND COALESCE(is_duplicate, false) = false AND voided_at IS NULL)";
    for (const text of [sql.transactions, sql.summary, sql.breakdown]) {
      expect(text).toContain(bookable);
      expect(text).toContain('FROM invoice_records');
    }
    expect(sql.excluded).toContain(`NOT ${bookable}`);
    expect(sql.excluded).toContain("WHEN voided_at IS NOT NULL THEN 'voided'");
    expect(sql.excluded).toContain("(status = 'duplicate' OR COALESCE(is_duplicate, false))");
  });

  it('include=all keeps duplicates and manual review but never voided rows', () => {
    const sql = buildReportSql('invoice_records', GOODS_COLUMNS, 'all');
    expect(sql.summary).toContain('AND voided_at IS NULL');
    expect(sql.summary).not.toContain('manual_review');
    expect(sql.excluded).toContain('NOT voided_at IS NULL');
  });

  it('works before migration 002 and on the expenses table', () => {
    const goods = buildReportSql('invoice_records', GOODS_BEFORE_002, 'all');
    expect(goods.summary).toContain('AND true');
    expect(goods.summary).not.toContain('voided_at');
    expect(goods.excluded).toContain('NOT true');

    const expenses = buildReportSql('bank_invoice_records', EXPENSE_COLUMNS, 'bookable');
    expect(expenses.summary).not.toContain('is_duplicate');
    expect(expenses.transactions).toContain('false AS is_duplicate');
    expect(expenses.excluded).toContain("WHEN false THEN 'voided'");
  });

  it('the period queries take $1/$2, undated rows are counted separately', () => {
    const sql = buildReportSql('invoice_records', GOODS_COLUMNS, 'bookable');
    expect(sql.summary).toContain('invoice_date >= $1::date AND invoice_date < $2::date');
    expect(sql.undated).toContain('invoice_date IS NULL');
    expect(sql.undated).not.toContain('$1');
    // Same records as the list behind ?undated=1: every non-voided record, in both include modes.
    expect(sql.undated).toContain('AND voided_at IS NULL');
    expect(sql.undated).not.toContain('manual_review');
    expect(buildReportSql('invoice_records', GOODS_COLUMNS, 'all').undated).toBe(sql.undated);
    expect(sql.years).toContain('voided_at IS NULL');
  });

  it('never selects IBAN, notes or payment details for the browser', () => {
    const sql = buildReportSql('invoice_records', GOODS_COLUMNS, 'bookable');
    expect(sql.transactions).not.toMatch(/\biban\b|\bnotes\b|payment_reference/);
    expect(sql.transactions).toContain(`${reportCurrencySql('currency')} AS currency`);
  });

  it('groups currencies the same way as reportCurrency (upper-cased, empty = EUR, $ kept apart)', () => {
    const sql = buildReportSql('invoice_records', GOODS_COLUMNS, 'bookable');
    for (const text of [sql.summary, sql.breakdown, sql.excluded, sql.undated]) {
      expect(text).toContain('upper(btrim(currency::text))');
    }
    expect(CURRENCY_SQL).toBe(reportCurrencySql('currency'));
    expect(CURRENCY_SQL).toContain("WHEN '' THEN 'EUR'");
    expect(CURRENCY_SQL).toContain("WHEN '€' THEN 'EUR'");
  });
});
