import { describe, expect, it } from 'vitest';
import {
  bucketKeyFor,
  getRange,
  parseReportPeriod,
  periodKey,
  periodLabel,
  quarterOfMonth,
  resolveReportSelection,
  selectionPart,
  yearBuckets,
} from '@/lib/report-range';

describe('getRange quarter', () => {
  it('quarters are three months, half-open', () => {
    expect(getRange('quarter', 2026, 1)).toEqual({ from: '2026-01-01', to: '2026-04-01' });
    expect(getRange('quarter', 2026, 2)).toEqual({ from: '2026-04-01', to: '2026-07-01' });
    expect(getRange('quarter', 2026, 3)).toEqual({ from: '2026-07-01', to: '2026-10-01' });
  });

  it('Q4 wraps into the next year', () => {
    expect(getRange('quarter', 2026, 4)).toEqual({ from: '2026-10-01', to: '2027-01-01' });
    expect(getRange('quarter', 2200, 4)).toEqual({ from: '2200-10-01', to: '2201-01-01' });
  });

  it.each([0, 5, -1, 1.5, NaN])('invalid quarter %s throws', (q) => {
    expect(() => getRange('quarter', 2026, q)).toThrowError(new Error('Invalid report quarter'));
  });

  it('checks the year first', () => {
    expect(() => getRange('quarter', 1999, 9)).toThrowError(new Error('Invalid report year'));
  });

  it('quarterOfMonth', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(quarterOfMonth)).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4]);
  });
});

describe('selection', () => {
  const now = new Date(2026, 11, 5);

  it('defaults to the month of the latest record', () => {
    expect(resolveReportSelection({}, '2025-08-14', now)).toEqual({ period: 'month', year: 2025, month: 8, quarter: 3 });
  });

  it('defaults to the current month without data', () => {
    expect(resolveReportSelection({}, null, now)).toEqual({ period: 'month', year: 2026, month: 12, quarter: 4 });
  });

  it('the no-data default is the Amsterdam month, not the server month', () => {
    // 23:30 UTC on 30 Nov / 31 Dec is already 1 Dec / 1 Jan in Amsterdam (UTC+1).
    expect(resolveReportSelection({}, null, new Date('2026-11-30T23:30:00Z'))).toMatchObject({ year: 2026, month: 12 });
    expect(resolveReportSelection({}, null, new Date('2026-12-31T23:30:00Z'))).toMatchObject({
      year: 2027,
      month: 1,
      quarter: 1,
    });
    // 22:30 UTC on 31 Mar 2026 is 00:30 on 1 Apr in Amsterdam (summer time, UTC+2).
    expect(resolveReportSelection({}, null, new Date('2026-03-31T22:30:00Z'))).toMatchObject({ month: 4, quarter: 2 });
  });

  it('reads period, year, month and quarter', () => {
    expect(resolveReportSelection({ period: 'quarter', year: '2024', month: '2', quarter: '4' }, '2025-08-14', now)).toEqual({
      period: 'quarter',
      year: 2024,
      month: 2,
      quarter: 4,
    });
    expect(resolveReportSelection({ period: ['year'], year: ['2023'] }, null, now).period).toBe('year');
  });

  it('falls back on invalid values', () => {
    const s = resolveReportSelection({ period: 'week', year: '1800', month: '13', quarter: '9' }, '2025-08-14', now);
    expect(s).toEqual({ period: 'month', year: 2025, month: 8, quarter: 3 });
    expect(resolveReportSelection({ year: '2024abc' }, '2025-08-14', now).year).toBe(2025);
  });

  it('parseReportPeriod', () => {
    expect(parseReportPeriod('quarter')).toBe('quarter');
    expect(parseReportPeriod('year')).toBe('year');
    expect(parseReportPeriod('x')).toBe('month');
    expect(parseReportPeriod(undefined)).toBe('month');
  });

  it('labels, keys and the getRange part', () => {
    const base = { year: 2026, month: 3, quarter: 1 };
    expect(periodLabel({ ...base, period: 'month' })).toBe('March 2026');
    expect(periodLabel({ ...base, period: 'quarter' })).toBe('Q1 2026');
    expect(periodLabel({ ...base, period: 'year' })).toBe('2026');
    expect(periodKey({ ...base, period: 'month' })).toBe('2026-03');
    expect(periodKey({ ...base, period: 'quarter' })).toBe('2026-Q1');
    expect(periodKey({ ...base, period: 'year' })).toBe('2026');
    expect(selectionPart({ ...base, period: 'quarter' })).toBe(1);
    expect(selectionPart({ ...base, period: 'month' })).toBe(3);
  });
});

describe('year buckets', () => {
  it('quarters and months of a year', () => {
    const q = yearBuckets(2026, 'quarter');
    expect(q.map((b) => b.key)).toEqual(['2026-Q1', '2026-Q2', '2026-Q3', '2026-Q4']);
    expect(q[3]).toEqual({ key: '2026-Q4', label: 'Q4 2026', from: '2026-10-01', to: '2027-01-01' });
    const m = yearBuckets(2026, 'month');
    expect(m).toHaveLength(12);
    expect(m[11]).toEqual({ key: '2026-12', label: 'Dec 2026', from: '2026-12-01', to: '2027-01-01' });
  });

  it('bucketKeyFor', () => {
    expect(bucketKeyFor('2026-05', 'quarter')).toBe('2026-Q2');
    expect(bucketKeyFor('2026-05-31', 'month')).toBe('2026-05');
    expect(bucketKeyFor('2026-13', 'month')).toBeNull();
    expect(bucketKeyFor('', 'quarter')).toBeNull();
  });
});
