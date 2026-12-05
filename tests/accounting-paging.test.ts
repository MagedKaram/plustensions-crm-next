import { describe, expect, it } from 'vitest';

import { listFilters, listHref, readListState } from '@/lib/accounting/list-params';
import { clampPage, pageCount, pageItems, pageWindow, parsePaging } from '@/lib/accounting/paging';

describe('paging', () => {
  it('parses page and page size with defaults', () => {
    expect(parsePaging(undefined, undefined)).toEqual({ page: 1, pageSize: 50 });
    expect(parsePaging('3', '25')).toEqual({ page: 3, pageSize: 25 });
    expect(parsePaging('0', '1000')).toEqual({ page: 1, pageSize: 50 });
    expect(parsePaging('-2', '100')).toEqual({ page: 1, pageSize: 100 });
    expect(parsePaging('1.5', 'abc')).toEqual({ page: 1, pageSize: 50 });
  });

  it('counts and clamps pages', () => {
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(50, 50)).toBe(1);
    expect(pageCount(51, 50)).toBe(2);
    expect(clampPage(9, 120, 50)).toBe(3);
    expect(clampPage(0, 120, 50)).toBe(1);
    expect(pageWindow({ page: 3, pageSize: 25 })).toEqual({ limit: 25, offset: 50 });
  });

  it('numbered page items with gaps', () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageItems(6, 20)).toEqual([1, 'gap', 4, 5, 6, 7, 8, 'gap', 20]);
    expect(pageItems(4, 20)).toEqual([1, 2, 3, 4, 5, 6, 'gap', 20]);
    expect(pageItems(20, 20)).toEqual([1, 'gap', 18, 19, 20]);
  });
});

describe('list URL state', () => {
  it('reads and validates filters', () => {
    const state = readListState({
      q: '  acme ',
      status: 'manual_review',
      from: '2026-01-01',
      to: '2026-02-30',
      undated: '1',
      voided: 'on',
      include: 'all',
      page: '2',
      pageSize: '100',
    });
    expect(state).toEqual({
      q: 'acme',
      status: 'manual_review',
      from: '2026-01-01',
      to: '',
      undated: true,
      voided: true,
      include: 'all',
      page: 2,
      pageSize: 100,
      ignored: ['To date'],
    });
    expect(listFilters(state)).toEqual({
      q: 'acme',
      status: 'manual_review',
      from: '2026-01-01',
      to: '',
      undated: true,
      voided: true,
    });
  });

  it('drops unknown statuses and takes the first of repeated params', () => {
    const state = readListState({ status: "x' OR 1=1", q: ['a', 'b'] });
    expect(state.status).toBe('');
    expect(state.q).toBe('a');
    expect(state.ignored).toEqual(['status']);
    expect(state.include).toBe('bookable');
  });

  it('links keep the filters and leave defaults out', () => {
    const state = readListState({ q: 'a&b', status: 'success', include: 'all', pageSize: '25', undated: '1' });
    expect(listHref('/bank', state, { page: 3 })).toBe('/bank?q=a%26b&status=success&undated=1&include=all&pageSize=25&page=3');
    expect(listHref('/bank', readListState({}), { page: 1 })).toBe('/bank');
  });
});
