import { describe, expect, it } from 'vitest';
import {
  CUSTOMER_SORTS,
  DEFAULT_SALES_PERIOD,
  PRODUCT_SORTS,
  normalizeCustomerName,
  parseCustomerKey,
  parseCustomerSort,
  parseFamily,
  parseProductId,
  parseProductSort,
  parseSalesPeriod,
  parseSortDir,
  parseStatusFilter,
} from '@/lib/sales-logic';

describe('sales query parameters', () => {
  it('period: 3m / 6m / 12m / all, default 12m', () => {
    expect(DEFAULT_SALES_PERIOD).toBe('12m');
    expect(parseSalesPeriod('3m')).toBe('3m');
    expect(parseSalesPeriod(' 6M ')).toBe('6m');
    expect(parseSalesPeriod('all')).toBe('all');
    expect(parseSalesPeriod(['3m', '6m'])).toBe('3m');
    for (const bad of [undefined, null, '', '24m', '12', 'ALL;DROP', 12, {}]) expect(parseSalesPeriod(bad)).toBe('12m');
  });

  it('status filter: one of the four statuses, else all', () => {
    expect(parseStatusFilter('due')).toBe('due');
    expect(parseStatusFilter('Lapsed')).toBe('lapsed');
    expect(parseStatusFilter('lost')).toBe('lost');
    expect(parseStatusFilter('active')).toBe('active');
    for (const bad of [undefined, '', 'stopped', 'all', '__proto__']) expect(parseStatusFilter(bad)).toBe('all');
  });

  it('sort keys come from a fixed list (no prototype keys)', () => {
    expect(parseCustomerSort('revenue')).toBe('revenue');
    expect(parseCustomerSort('LAST')).toBe('last');
    expect(parseCustomerSort('constructor')).toBe('status');
    expect(parseCustomerSort('__proto__')).toBe('status');
    expect(parseCustomerSort("name'; --")).toBe('status');
    expect(parseProductSort('trend')).toBe('trend');
    expect(parseProductSort('toString')).toBe('revenue');
    expect(parseProductSort(undefined)).toBe('revenue');
    expect(Object.keys(CUSTOMER_SORTS)).toContain(parseCustomerSort('gap'));
    expect(Object.keys(PRODUCT_SORTS)).toContain(parseProductSort('customers'));
  });

  it('sort direction: asc / desc, else the sort first direction', () => {
    expect(parseSortDir('asc', 'desc')).toBe('asc');
    expect(parseSortDir('DESC', 'asc')).toBe('desc');
    expect(parseSortDir('up', 'desc')).toBe('desc');
    expect(parseSortDir(undefined, 'asc')).toBe('asc');
  });

  it('product id: positive safe integer only', () => {
    expect(parseProductId('117')).toBe(117);
    expect(parseProductId(' 42 ')).toBe(42);
    expect(parseProductId(['7'])).toBe(7);
    for (const bad of [undefined, '', '0', '-1', '1.5', '1e3', '12abc', '9999999999999999', 'NaN', ' ', 5]) {
      expect(parseProductId(bad)).toBeNull();
    }
  });

  it('family: kept exactly as written (only trimmed), never merged with a similar name', () => {
    expect(parseFamily(' MOOD COLOR CREAM ')).toBe('MOOD COLOR CREAM');
    expect(parseFamily('MOOD COLOR 100ML')).toBe('MOOD COLOR 100ML');
    expect(parseFamily('MOOD COLOR CREAM 7/0 OUD MODEL')).toBe('MOOD COLOR CREAM 7/0 OUD MODEL');
    expect(parseFamily("O'Neil 50% _x_")).toBe("O'Neil 50% _x_");
    expect(parseFamily('')).toBeNull();
    expect(parseFamily('   ')).toBeNull();
    expect(parseFamily('a'.repeat(201))).toBeNull();
    expect(parseFamily('a'.repeat(200))).toHaveLength(200);
    expect(parseFamily('bad\u0000name')).toBeNull();
    expect(parseFamily('line\nbreak')).toBeNull();
    expect(parseFamily(undefined)).toBeNull();
  });

  it('customer key: trimmed text up to 300 characters', () => {
    expect(parseCustomerKey(' DEV1001 ')).toBe('DEV1001');
    expect(parseCustomerKey('info@salon.example')).toBe('info@salon.example');
    expect(parseCustomerKey('x'.repeat(301))).toBeNull();
    expect(parseCustomerKey('')).toBeNull();
    expect(parseCustomerKey('a\u0007b')).toBeNull();
  });

  it('customer names group case- and space-insensitively', () => {
    expect(normalizeCustomerName('  Kapsalon   De  Linde ')).toBe('kapsalon de linde');
    expect(normalizeCustomerName('KAPSALON\tDE LINDE')).toBe('kapsalon de linde');
    expect(normalizeCustomerName(null)).toBe('');
  });
});
