import { describe, expect, it } from 'vitest';
import { daysAgo, familyHref, gapText, salesQuery, searchText } from '@/app/components/sales/format';
import { isSalesSchemaMissing } from '@/lib/sales';

describe('sales page helpers', () => {
  it('words a usual gap in days, weeks or months', () => {
    expect(gapText(14)).toBe('Every 14 days');
    expect(gapText(21)).toBe('Every 3 weeks');
    expect(gapText(34)).toBe('Every 5 weeks');
    expect(gapText(63)).toBe('Every 2 months');
    expect(gapText(120)).toBe('Every 4 months');
  });

  it('words days since an order', () => {
    expect(daysAgo(0)).toBe('Today');
    expect(daysAgo(1)).toBe('Yesterday');
    expect(daysAgo(45)).toBe('45 days ago');
  });

  it('builds a query string without default or empty values', () => {
    expect(salesQuery({ period: '12m' }, { period: '12m' })).toBe('');
    expect(salesQuery({ status: 'due', q: '', period: '3m' }, { period: '12m' })).toBe('?status=due&period=3m');
    expect(salesQuery({ q: 'De Krul & Co' })).toBe('?q=De+Krul+%26+Co');
  });

  it('links a family by its name in the query string, never in the path', () => {
    expect(familyHref('OXI 1000ML')).toBe('/sales/products/family?name=OXI+1000ML');
    expect(familyHref('MOOD COLOR CREAM 7/0 OUD MODEL', '3m')).toBe('/sales/products/family?name=MOOD+COLOR+CREAM+7%2F0+OUD+MODEL&period=3m');
    expect(familyHref('A & B?#x', '12m')).toBe('/sales/products/family?name=A+%26+B%3F%23x');
    const url = new URL(familyHref('MOOD COLOR CREAM 7/0 OUD MODEL', 'all'), 'http://local');
    expect(url.pathname).toBe('/sales/products/family');
    expect(url.searchParams.get('name')).toBe('MOOD COLOR CREAM 7/0 OUD MODEL');
    expect(url.searchParams.get('period')).toBe('all');
  });

  it('compares search text without case or extra spaces', () => {
    expect(searchText('  Mood   Color	Cream ')).toBe('mood color cream');
    expect(searchText(null)).toBe('');
  });

  it('recognises a missing sales table or column, and nothing else', () => {
    expect(isSalesSchemaMissing({ code: '42P01' })).toBe(true);
    expect(isSalesSchemaMissing({ code: '42703' })).toBe(true);
    expect(isSalesSchemaMissing({ code: '28P01' })).toBe(false);
    expect(isSalesSchemaMissing(new Error('connection refused'))).toBe(false);
    expect(isSalesSchemaMissing(null)).toBe(false);
  });
});
