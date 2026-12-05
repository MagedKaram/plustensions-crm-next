import { describe, expect, it } from 'vitest';
import { getRange, type ReportPeriod } from '@/lib/report-range';

// The getRange that lived in lib/reports.ts before the move, copied verbatim (reformatted) as a reference.
function oldGetRange(period: ReportPeriod, year: number, month: number) {
  if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new Error('Invalid report year');
  if (period === 'year') return { from: `${year}-01-01`, to: `${year + 1}-01-01` };
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error('Invalid report month');
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return {
    from: `${year}-${String(month).padStart(2, '0')}-01`,
    to: `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`,
  };
}

function outcome(fn: () => unknown) {
  try {
    return { value: fn() };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

describe('getRange', () => {
  it('month ranges are half-open and month 12 wraps into the next year', () => {
    expect(getRange('month', 2024, 1)).toEqual({ from: '2024-01-01', to: '2024-02-01' });
    expect(getRange('month', 2024, 9)).toEqual({ from: '2024-09-01', to: '2024-10-01' });
    expect(getRange('month', 2024, 12)).toEqual({ from: '2024-12-01', to: '2025-01-01' });
    expect(getRange('month', 2200, 12)).toEqual({ from: '2200-12-01', to: '2201-01-01' });
  });

  it('year ranges ignore the month', () => {
    expect(getRange('year', 2024, 1)).toEqual({ from: '2024-01-01', to: '2025-01-01' });
    expect(getRange('year', 2024, NaN)).toEqual({ from: '2024-01-01', to: '2025-01-01' });
    expect(getRange('year', 2024, 99)).toEqual({ from: '2024-01-01', to: '2025-01-01' });
  });

  it.each([1999, 2201, 2024.5, NaN, Infinity, -2024])('invalid year %s throws "Invalid report year"', (year) => {
    expect(() => getRange('month', year, 1)).toThrowError(new Error('Invalid report year'));
    expect(() => getRange('year', year, 1)).toThrowError(new Error('Invalid report year'));
  });

  it.each([0, 13, -1, 1.5, NaN, Infinity])('invalid month %s throws "Invalid report month"', (month) => {
    expect(() => getRange('month', 2024, month)).toThrowError(new Error('Invalid report month'));
  });

  it('year is checked before month', () => {
    expect(() => getRange('month', 1999, 13)).toThrowError(new Error('Invalid report year'));
  });

  it('matches the old implementation for every month/period/edge year', () => {
    const years = [1999, 2000, 2001, 2024, 2199, 2200, 2201, 2024.5, NaN];
    const months = [-1, 0, 1, 2, 9, 10, 11, 12, 13, 1.5, NaN];
    for (const period of ['month', 'year'] as const) {
      for (const year of years) {
        for (const month of months) {
          expect(outcome(() => getRange(period, year, month))).toEqual(outcome(() => oldGetRange(period, year, month)));
        }
      }
    }
  });
});
