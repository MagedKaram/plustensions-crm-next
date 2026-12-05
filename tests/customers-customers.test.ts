import { describe, expect, it } from 'vitest';
import {
  customerContact,
  customerCtes,
  customerHref,
  customerKeyResolutionSql,
  customerKpis,
  invoiceDayExpression,
  likePattern,
  statementItems,
  statementTotals,
} from '@/lib/customers';
import type { InvoiceOptionalColumns } from '@/lib/schema';
import { currencyGroupSql } from '@/lib/format';

const ALL = new Proxy({}, { get: () => true }) as InvoiceOptionalColumns;
const NONE = {} as InvoiceOptionalColumns;

describe('customerHref (unchanged contract)', () => {
  it('code, else email, else name, else invoice number', () => {
    expect(customerHref({ customer_code: ' C1 ', customer_email: 'a@b.nl' })).toBe('/customers/C1');
    expect(customerHref({ customer_email: 'a@b.nl', customer_name: 'Salon' })).toBe('/customers/a%40b.nl');
    expect(customerHref({ customer_name: 'Salon & Co' })).toBe('/customers/Salon%20%26%20Co');
    expect(customerHref({ invoice_number: '2026-1' })).toBe('/customers/2026-1');
    expect(customerHref({})).toBeNull();
  });
});

describe('customer key SQL', () => {
  it('one shared CTE builds customer_key as code, email, borrowed email, name, invoice number', () => {
    const sql = customerCtes(ALL);
    expect(sql).toMatch(/COALESCE\(\s*NULLIF\(customer_code, ''\),\s*customer_email,\s*MAX\(customer_email\) OVER \(PARTITION BY lower\(btrim\(customer_name\)\)\),\s*NULLIF\(customer_name, ''\),\s*invoice_number\s*\) AS customer_key/);
    expect(sql).toContain(`${currencyGroupSql('currency')} AS currency`);
    expect(sql).toContain('customer_phone,');
    expect(customerCtes(NONE)).toContain('NULL::text AS customer_phone');
    expect(customerCtes(NONE)).toContain('NULL::text AS customer_folder_id');
  });

  it('resolution is the union of the exact key group and every group matched by code, email or name', () => {
    const sql = customerKeyResolutionSql(ALL);
    expect(sql.startsWith('WITH base AS (')).toBe(true);
    expect(sql).toContain(customerCtes(ALL));
    expect(sql).toContain('SELECT DISTINCT customer_key FROM normalized WHERE customer_key = $1');
    expect(sql).not.toContain('NOT EXISTS');
    expect(sql).toContain('btrim(customer_code) = btrim($1)');
    expect(sql).toContain('lower(customer_email) = lower(btrim($1))');
    expect(sql).toContain('lower(btrim(customer_name)) = lower(btrim($1))');
    expect(sql).toMatch(/customer_keys AS \(\s*SELECT customer_key FROM direct_keys\s*UNION\s*SELECT customer_key FROM indirect_keys\s*\)$/);
    // only $1 is used: the key is always a bind parameter, never interpolated
    expect(sql.match(/\$\d+/g)?.every((p) => p === '$1')).toBe(true);
  });

  it('likePattern escapes wildcards', () => {
    expect(likePattern('50%_off\\x')).toBe('%50\\%\\_off\\\\x%');
  });
});

describe('customer KPIs and statement', () => {
  const rows = [
    { invoice_number: '5', status: 'pending', total: '100.00', currency: 'EUR', is_overdue: true, paid_day: null, invoice_day: '2026-10-01' },
    { invoice_number: '4', status: 'pending', total: '50', currency: 'USD', is_overdue: false, paid_day: null, invoice_day: '2026-11-20' },
    { invoice_number: '3', status: 'sending', total: '999', currency: 'EUR', is_overdue: false, paid_day: null, invoice_day: '2026-12-01' },
    { invoice_number: '2', status: 'paid', total: '20.5', currency: 'EUR', is_overdue: false, paid_day: '2026-03-01', invoice_day: '2025-12-20' },
    { invoice_number: '1', status: 'paid', total: '70', currency: 'EUR', is_overdue: false, paid_day: '2025-05-01', invoice_day: '2025-04-01' },
    { invoice_number: '0', status: 'pending', total: '10', currency: 'EUR', is_overdue: true, paid_day: null, invoice_day: '2026-01-01' },
  ];

  it('groups every KPI per currency and never counts sending rows', () => {
    const kpis = customerKpis(rows, '2026-12-05');
    expect(kpis.open).toEqual({ count: 3, totals: [{ currency: 'EUR', amount: 110 }, { currency: 'USD', amount: 50 }] });
    expect(kpis.overdue).toEqual({ count: 2, totals: [{ currency: 'EUR', amount: 110 }] });
    expect(kpis.paidThisYear).toEqual({ count: 1, totals: [{ currency: 'EUR', amount: 20.5 }] });
  });

  it('statement lists pending invoices only and totals per currency', () => {
    expect(statementItems(rows).map((r) => r.invoice_number)).toEqual(['5', '4', '0']);
    expect(statementTotals(rows)).toEqual([{ currency: 'EUR', amount: 110 }, { currency: 'USD', amount: 50 }]);
    expect(statementTotals([])).toEqual([]);
    expect(statementTotals([{ status: 'pending', currency: '', total: '0.10' }, { status: 'PENDING', currency: null, total: '0.20' }])).toEqual([
      { currency: 'EUR', amount: 0.3 },
    ]);
  });

  it('contact takes the latest non-empty value of each field', () => {
    const contact = customerContact(
      [
        { customer_name: 'Salon New', customer_code: null, customer_email: null, customer_phone: ' ', customer_folder_id: null },
        { customer_name: 'Salon Old', customer_code: 'C9', customer_email: 'old@b.nl', customer_phone: '0612', customer_folder_id: 'f1' },
      ],
      'C9',
    );
    expect(contact).toEqual({
      customer_key: 'C9', customer_name: 'Salon New', customer_code: 'C9', customer_email: 'old@b.nl', customer_phone: '0612', customer_folder_id: 'f1',
    });
  });
});

describe('invoiceDayExpression (customer statement, accountant list and export)', () => {
  it('invoice_date first, then the Amsterdam day of sent_at, then of created_at', () => {
    const sql = invoiceDayExpression({ invoiceDate: true, sentAt: true, createdAt: true });
    expect(sql).toBe(
      "COALESCE(to_char(invoice_date::date, 'YYYY-MM-DD'), " +
        "to_char(sent_at AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM-DD'), " +
        "to_char(created_at AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM-DD'))",
    );
  });

  it('only uses columns that exist', () => {
    expect(invoiceDayExpression({ invoiceDate: false, sentAt: true, createdAt: false })).toBe(
      "to_char(sent_at AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM-DD')",
    );
    expect(invoiceDayExpression({ invoiceDate: true, sentAt: false, createdAt: false })).toBe("to_char(invoice_date::date, 'YYYY-MM-DD')");
    expect(invoiceDayExpression({ invoiceDate: false, sentAt: false, createdAt: false })).toBe('NULL::text');
  });
});
