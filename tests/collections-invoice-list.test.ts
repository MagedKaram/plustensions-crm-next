import { describe, expect, it } from 'vitest';
import { currencyGroupSql } from '@/lib/format';
import {
  agingCondition,
  agingHref,
  agingLinkLabel,
  agingTable,
  buildInvoiceWhere,
  dueSourceLabel,
  exportHref,
  invoiceExportCsv,
  listHref,
  listSelectColumns,
  monthlyBars,
  orderByClause,
  pageWindow,
  parseCurrencyFilter,
  parseInvoiceListQuery,
  sortHref,
  statusTable,
  stuckSendingExpression,
  stuckSendingHeading,
  summarizeStats,
  type InvoiceExportRow,
  type InvoiceListColumns,
} from '@/lib/invoice-list';

const ALL = new Proxy({}, { get: () => true }) as InvoiceListColumns;
const NONE = {} as InvoiceListColumns;

describe('parseInvoiceListQuery', () => {
  it('defaults', () => {
    expect(parseInvoiceListQuery({})).toEqual({
      status: 'all', search: '', customer: '', delivery: 'all', aging: '', currency: '', sort: 'number', dir: 'desc', page: 1, pageSize: 10,
    });
  });

  it('reads URLSearchParams and records alike, and falls back on junk', () => {
    const q = parseInvoiceListQuery(new URLSearchParams('status=overdue&aging=31-60&sort=due&page=3&pageSize=50&delivery=emailed'));
    expect(q).toMatchObject({ status: 'overdue', aging: '31-60', sort: 'due', dir: 'asc', page: 3, pageSize: 50, delivery: 'emailed' });
    const junk = parseInvoiceListQuery({
      status: "x'; drop table invoices; --", aging: '5-10', sort: 'total; delete', dir: 'up', page: '-4', pageSize: '1000', delivery: 'fax',
    });
    expect(junk).toMatchObject({ status: 'all', aging: '', sort: 'number', dir: 'desc', page: 1, pageSize: 10, delivery: 'all' });
    expect(parseInvoiceListQuery({ status: ['paid', 'pending'], search: 'a'.repeat(500) })).toMatchObject({ status: 'paid' });
    expect(parseInvoiceListQuery({ search: 'a'.repeat(500) }).search).toHaveLength(200);
  });
});

describe('links', () => {
  const q = parseInvoiceListQuery({ status: 'pending', search: 'salon & co', sort: 'total', dir: 'asc', page: '4', pageSize: '20' });

  it('listHref keeps every filter and only non-default values', () => {
    expect(listHref(parseInvoiceListQuery({}))).toBe('/');
    const href = listHref(q, { page: 2 });
    const params = new URLSearchParams(href.slice(2));
    expect(Object.fromEntries(params)).toEqual({
      status: 'pending', search: 'salon & co', sort: 'total', dir: 'asc', pageSize: '20', page: '2',
    });
  });

  it('sortHref flips the active column and resets the page', () => {
    const flip = new URLSearchParams(sortHref(q, 'total').slice(2));
    expect(flip.get('dir')).toBe('desc');
    expect(flip.get('page')).toBeNull();
    expect(flip.get('status')).toBe('pending');
    const other = new URLSearchParams(sortHref(q, 'customer').slice(2));
    expect([other.get('sort'), other.get('dir')]).toEqual(['customer', 'asc']);
  });

  it('exportHref carries filters and sort but no paging', () => {
    const params = new URLSearchParams(exportHref(q).split('?')[1]);
    expect(params.get('search')).toBe('salon & co');
    expect(params.get('sort')).toBe('total');
    expect(params.has('page')).toBe(false);
    expect(params.has('pageSize')).toBe(false);
  });

  it('agingHref', () => {
    expect(agingHref('31-60')).toBe('/?status=overdue&aging=31-60');
    expect(agingHref('not_due')).toBe('/?status=pending&aging=not_due');
  });

  it('pageWindow', () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(1, 10)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(5, 10)).toEqual([3, 4, 5, 6, 7]);
    expect(pageWindow(10, 10)).toEqual([6, 7, 8, 9, 10]);
    expect(pageWindow(99, 3)).toEqual([1, 2, 3]);
    expect(pageWindow(0, 0)).toEqual([1]);
  });
});

describe('SQL building', () => {
  it('user text is always a parameter', () => {
    const where = buildInvoiceWhere(
      { status: 'paid', search: "o'hara", customer: 'C1', delivery: 'emailed', aging: '' },
      ALL,
    );
    expect(where.params).toEqual(['paid', "%o'hara%", 'C1']);
    expect(where.sql).toContain('status = $1');
    expect(where.sql).toContain('ILIKE $2');
    expect(where.sql).toContain('customer_code = $3');
    expect(where.sql).not.toContain("o'hara");
  });

  it('overdue and aging filters use the schema helpers', () => {
    const where = buildInvoiceWhere({ status: 'overdue', search: '', customer: '', delivery: 'all', aging: '61-90' }, ALL);
    expect(where.params).toEqual([]);
    expect(where.sql).toContain("status = 'pending'");
    expect(where.sql).toContain('BETWEEN 61 AND 90');
    expect(agingCondition('not_due', ALL)).toContain('NOT');
    expect(agingCondition('90+', ALL)).toContain('> 90');
    expect(buildInvoiceWhere({ status: 'all', search: '', customer: '', delivery: 'all', aging: '' }, ALL).sql).toBe('');
  });

  it('ORDER BY comes from the whitelist with an invoice-number tie-break', () => {
    const order = orderByClause('customer', 'asc', ALL);
    expect(order).toMatch(/^ORDER BY lower\(COALESCE\(customer_name, ''\)\) ASC NULLS LAST, .+ ASC NULLS LAST, invoice_number ASC$/);
    expect(orderByClause('number', 'desc', ALL)).toMatch(/^ORDER BY NULLIF\(regexp_replace.+DESC NULLS LAST, invoice_number DESC$/);
    expect(orderByClause('due', 'desc', ALL)).toContain('COALESCE(due_date::date');
  });

  it('degrades without migration-002 columns', () => {
    expect(stuckSendingExpression(NONE)).toBe('false');
    expect(stuckSendingExpression(ALL)).toContain("interval '15 minutes'");
    const select = listSelectColumns(NONE);
    expect(select).toContain('NULL::timestamptz AS sending_started_at');
    expect(select).toContain('NULL::text AS payment_method');
    expect(listSelectColumns(ALL)).toContain('sending_started_at AS sending_started_at');
  });
});

describe('aggregates never mix currencies', () => {
  it('summarizeStats adds counts, keeps amounts per currency', () => {
    const stats = summarizeStats([
      { currency: 'EUR', total: '3', pending: '2', paid: '1', pending_no_email: '1', pending_amount: '100.50', paid_amount: '20', overdue: '1', overdue_amount: '50', overdue_no_email: '0' },
      { currency: 'USD', total: '1', pending: '1', paid: '0', pending_no_email: '0', pending_amount: '10', paid_amount: '0', overdue: '0', overdue_amount: '0', overdue_no_email: '0' },
    ]);
    expect(stats).toMatchObject({ total: 4, pending: 3, paid: 1, pendingNoEmail: 1, overdue: 1 });
    expect(stats.pendingAmounts).toEqual([{ currency: 'EUR', amount: 100.5 }, { currency: 'USD', amount: 10 }]);
    expect(stats.paidAmounts).toEqual([{ currency: 'EUR', amount: 20 }]);
    expect(stats.overdueAmounts).toEqual([{ currency: 'EUR', amount: 50 }]);
    expect(summarizeStats([]).pendingAmounts).toEqual([]);
  });

  it('agingTable fills all buckets per currency, EUR first', () => {
    const table = agingTable([
      { currency: 'USD', bucket: '90+', count: '1', amount: '5' },
      { currency: 'EUR', bucket: 'not_due', count: '2', amount: '30' },
      { currency: 'EUR', bucket: '1-30', count: '1', amount: '12.25' },
      { currency: 'EUR', bucket: 'bogus', count: '9', amount: '9' },
    ]);
    expect(table.map((t) => t.currency)).toEqual(['EUR', 'USD']);
    expect(table[0].buckets['not_due']).toEqual({ count: 2, amount: 30 });
    expect(table[0].buckets['31-60']).toEqual({ count: 0, amount: 0 });
    expect(table[0].total).toEqual({ count: 3, amount: 42.25 });
    expect(table[1].buckets['90+']).toEqual({ count: 1, amount: 5 });
  });

  it('statusTable', () => {
    const rows = statusTable([
      { status: 'paid', currency: 'EUR', count: '2', amount: '10' },
      { status: 'pending', currency: 'EUR', count: '3', amount: '30' },
      { status: 'pending', currency: 'GBP', count: '1', amount: '7' },
    ]);
    expect(rows[0]).toEqual({ status: 'pending', count: 4, amounts: [{ currency: 'EUR', amount: 30 }, { currency: 'GBP', amount: 7 }] });
    expect(rows[1].status).toBe('paid');
  });

  it('monthlyBars scale within each currency', () => {
    const bars = monthlyBars([
      { month_key: '2026-02', month: 'Feb 2026', currency: 'EUR', total_amount: '1000', invoice_count: '4' },
      { month_key: '2026-01', month: 'Jan 2026', currency: 'EUR', total_amount: '500', invoice_count: '2' },
      { month_key: '2026-01', month: 'Jan 2026', currency: 'USD', total_amount: '10', invoice_count: '1' },
    ]);
    expect(bars.map((b) => `${b.monthKey} ${b.currency} ${b.percent}`)).toEqual([
      '2026-01 EUR 50', '2026-01 USD 100', '2026-02 EUR 100',
    ]);
  });
});

describe('dueSourceLabel', () => {
  it('reads due_date_source, else marks computed defaults', () => {
    expect(dueSourceLabel({ due_date_source: 'invoice' })).toBe('From invoice');
    expect(dueSourceLabel({ due_date_source: 'invoice_term_30' })).toBe('Invoice terms (30 days)');
    expect(dueSourceLabel({ due_date_source: 'default_14_days' })).toBe('Default term (14 days)');
    expect(dueSourceLabel({ due_date: null, effective_due_date: '2026-01-15' }, 21)).toBe('Default term (21 days)');
    expect(dueSourceLabel({ due_date: '2026-01-15', effective_due_date: '2026-01-15' })).toBeNull();
    expect(dueSourceLabel({})).toBeNull();
  });
});

describe('invoiceExportCsv', () => {
  const row = {
    invoice_number: '2026-114',
    invoice_date: '2026-05-01',
    due_date: null,
    effective_due_date: '2026-05-15',
    customer_code: '0042',
    customer_name: '=HYPERLINK("x")',
    customer_email: 'a@b.nl',
    customer_phone: '0612345678',
    currency: null,
    subtotal_excl_vat: null,
    vat_amount: '21.00',
    total: '121.5',
    status: 'paid',
    paid_at: new Date('2026-05-10T10:00:00Z'),
    payment_method: 'bank',
    reminder_count: 1,
    last_customer_reminder_at: null,
    accountant_handoff_at: null,
    mollie_checkout: 'https://mollie.test/p;1',
  } as unknown as InvoiceExportRow;

  it('Dutch Excel dialect: BOM, ; separator, decimal comma, guarded text, empty unknown VAT', () => {
    const csv = invoiceExportCsv([row]);
    expect(csv.startsWith('﻿')).toBe(true);
    const [header, line] = csv.slice(1).split('\r\n');
    expect(header.split(';')).toHaveLength(18);
    const cells = line.split(';');
    expect(cells[0]).toBe('2026-114');
    expect(cells[1]).toBe('01-05-2026');
    expect(cells[2]).toBe('15-05-2026');
    expect(cells[3]).toBe('"=""0042"""');
    expect(cells[4]).toBe(`"'=HYPERLINK(""x"")"`);
    expect(cells[7]).toBe('EUR');
    expect(cells[8]).toBe('');
    expect(cells[9]).toBe('21,00');
    expect(cells[10]).toBe('121,50');
    expect(cells[12]).toBe('10-05-2026 12:00');
    expect(cells[13]).toBe('bank');
    expect(cells[15]).toBe('');
    expect(line.endsWith('"https://mollie.test/p;1"')).toBe(true);
  });
});

describe('aging link labels and stuck-sending heading', () => {
  it('says "not yet due" for the not-due bucket and "overdue" for the others', () => {
    expect(agingLinkLabel('not_due', 2, 'EUR')).toBe('2 pending invoices not yet due in EUR');
    expect(agingLinkLabel('31-60', 1, 'USD')).toBe('1 pending invoice 31-60 days overdue in USD');
    expect(agingLinkLabel('90+', 3, 'EUR')).toBe('3 pending invoices 90+ days overdue in EUR');
  });

  it('uses the real total and says when the list is cut off', () => {
    expect(stuckSendingHeading(1, 1)).toBe('1 invoice is stuck in sending');
    expect(stuckSendingHeading(3, 3)).toBe('3 invoices are stuck in sending');
    expect(stuckSendingHeading(50, 73)).toBe('73 invoices are stuck in sending (oldest 50 shown)');
    // A count that lags behind the listed rows never undercounts.
    expect(stuckSendingHeading(4, 2)).toBe('4 invoices are stuck in sending');
  });
});

describe('currency filter', () => {
  it('parses ?currency= with the currency grouping, ignores junk', () => {
    expect(parseCurrencyFilter('usd')).toBe('USD');
    expect(parseCurrencyFilter(' eur ')).toBe('EUR');
    expect(parseCurrencyFilter('€')).toBe('EUR');
    expect(parseCurrencyFilter('')).toBe('');
    expect(parseCurrencyFilter('x'.repeat(13))).toBe('');
    expect(parseCurrencyFilter('US D')).toBe('');
    expect(parseCurrencyFilter('EU\u0000R')).toBe('');
    expect(parseInvoiceListQuery({ currency: 'gbp' }).currency).toBe('GBP');
    expect(parseInvoiceListQuery(new URLSearchParams('currency=%C2%A3')).currency).toBe('GBP');
  });

  it('is a bound parameter compared with the grouped currency', () => {
    const where = buildInvoiceWhere({ status: 'overdue', search: '', customer: '', delivery: 'all', aging: '31-60', currency: 'usd' }, ALL);
    expect(where.params).toEqual(['USD']);
    expect(where.sql).toContain(`${currencyGroupSql('currency')} = $1`);
    const mixed = buildInvoiceWhere({ status: 'paid', search: 'x', customer: '', delivery: 'all', aging: '', currency: "EUR'; --" }, ALL);
    expect(mixed.params).toEqual(['paid', '%x%']);
    expect(mixed.sql).not.toContain('--');
  });

  it('list, export and aging links carry it', () => {
    const q = parseInvoiceListQuery({ status: 'overdue', aging: '1-30', currency: 'USD' });
    expect(new URLSearchParams(listHref(q).slice(2)).get('currency')).toBe('USD');
    expect(new URLSearchParams(listHref(q, { currency: '' }).slice(2)).has('currency')).toBe(false);
    expect(new URLSearchParams(exportHref(q).split('?')[1]).get('currency')).toBe('USD');
    expect(agingHref('1-30', 'USD')).toBe('/?status=overdue&aging=1-30&currency=USD');
    expect(agingHref('not_due', 'eur')).toBe('/?status=pending&aging=not_due&currency=EUR');
    expect(agingHref('90+')).toBe('/?status=overdue&aging=90%2B');
  });
});
