import { describe, expect, it } from 'vitest';
import {
  REORDER_RULES,
  STOPPED_FAMILY_RULES,
  addDays,
  addMonths,
  clampGap,
  countByStatus,
  customerReorder,
  daysBetween,
  distinctDays,
  familyHabit,
  filterByStatus,
  isIsoDay,
  medianGapDays,
  monthKeys,
  reorderStatus,
  salesRange,
  sortCustomers,
  sortProducts,
  stoppedBuyingFamily,
  trendRatio,
  usualGapDays,
  type SortableCustomer,
  type SortableProduct,
} from '@/lib/sales-logic';

const TODAY = '2026-12-07';

/** Order days `gap` days apart, the last one `lastAgo` days before TODAY. */
function orders(count: number, gap: number, lastAgo = 0): string[] {
  return Array.from({ length: count }, (_, i) => addDays(TODAY, -lastAgo - (count - 1 - i) * gap));
}

describe('calendar days', () => {
  it('validates real days only', () => {
    expect(isIsoDay('2026-02-28')).toBe(true);
    expect(isIsoDay('2024-02-29')).toBe(true);
    expect(isIsoDay('2026-02-29')).toBe(false);
    expect(isIsoDay('2026-13-01')).toBe(false);
    expect(isIsoDay('2026-1-01')).toBe(false);
    expect(isIsoDay(20261207)).toBe(false);
    expect(isIsoDay(null)).toBe(false);
  });

  it('counts days across months, years and DST changes', () => {
    expect(daysBetween('2026-12-01', TODAY)).toBe(6);
    expect(daysBetween(TODAY, '2026-12-01')).toBe(-6);
    expect(daysBetween('2025-12-31', '2026-01-01')).toBe(1);
    expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2); // DST in Europe
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(() => daysBetween('2026-02-30', TODAY)).toThrow();
  });

  it('adds months and clamps the day to the month length', () => {
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
    expect(addMonths('2024-03-31', -1)).toBe('2024-02-29');
    expect(addMonths('2026-12-07', -12)).toBe('2025-12-07');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
    expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
  });

  it('lists month keys inclusively', () => {
    expect(monthKeys('2025-11', '2026-02')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(monthKeys('2026-02', '2026-02')).toEqual(['2026-02']);
    expect(monthKeys('2026-03', '2026-02')).toEqual([]);
  });

  it('keeps distinct valid days, oldest first', () => {
    expect(distinctDays(['2026-05-01', '2026-01-01', '2026-05-01', 'bad', null, '2026-02-30'])).toEqual([
      '2026-01-01',
      '2026-05-01',
    ]);
  });
});

describe('usual gap', () => {
  it('is the median gap between consecutive distinct order days', () => {
    expect(medianGapDays(['2026-01-01', '2026-01-31', '2026-03-02'])).toBe(30);
    // gaps 10, 20, 90 -> 20 (one outlier does not move it)
    expect(medianGapDays(['2026-01-01', '2026-01-11', '2026-01-31', '2026-05-01'])).toBe(20);
    // even number of gaps: mean of the two middle ones (10, 20, 30, 40 -> 25)
    expect(medianGapDays(['2026-01-01', '2026-01-11', '2026-01-31', '2026-03-02', '2026-04-11'])).toBe(25);
    // same-day invoices count once, order does not matter
    expect(medianGapDays(['2026-03-02', '2026-01-01', '2026-01-31', '2026-01-31'])).toBe(30);
    expect(medianGapDays(['2026-01-01'])).toBeNull();
    expect(medianGapDays([])).toBeNull();
  });

  it('uses the default below three order days', () => {
    expect(REORDER_RULES.defaultGapDays).toBe(45);
    expect(usualGapDays([])).toBe(45);
    expect(usualGapDays(['2026-01-01'])).toBe(45);
    expect(usualGapDays(['2026-01-01', '2026-01-21'])).toBe(45);
    // two invoices on one day are one order day
    expect(usualGapDays(['2026-01-01', '2026-01-21', '2026-01-21'])).toBe(45);
    expect(usualGapDays(['2026-01-01', '2026-01-21', '2026-02-10'])).toBe(20);
  });

  it('is clamped to 14..120 days and rounded', () => {
    expect(clampGap(3)).toBe(14);
    expect(clampGap(14)).toBe(14);
    expect(clampGap(120)).toBe(120);
    expect(clampGap(400)).toBe(120);
    expect(usualGapDays(orders(5, 7))).toBe(14);
    expect(usualGapDays(orders(5, 200))).toBe(120);
    // gaps 20 and 21 -> median 20.5 -> 21 (whole days)
    expect(usualGapDays(['2026-01-01', '2026-01-21', '2026-02-11'])).toBe(21);
  });
});

describe('reorder status', () => {
  it('uses the thresholds 1.25 x gap, 2 x gap and 365 days, edges included', () => {
    const gap = 40;
    expect(reorderStatus(0, gap)).toBe('active');
    expect(reorderStatus(50, gap)).toBe('active'); // 1.25 x 40 = 50
    expect(reorderStatus(51, gap)).toBe('due');
    expect(reorderStatus(80, gap)).toBe('due'); // 2 x 40
    expect(reorderStatus(81, gap)).toBe('lapsed');
    expect(reorderStatus(365, gap)).toBe('lapsed');
    expect(reorderStatus(366, gap)).toBe('lost');
  });

  it('compares fractional thresholds exactly (gap 30 -> active up to 37.5 days)', () => {
    expect(reorderStatus(37, 30)).toBe('active');
    expect(reorderStatus(38, 30)).toBe('due');
  });

  it('builds the customer facts from invoice days and today', () => {
    const days = orders(6, 30, 10);
    const r = customerReorder(days, TODAY)!;
    expect(r).toMatchObject({
      firstOrder: days[0],
      lastOrder: '2026-11-27',
      orders: 6,
      usualGapDays: 30,
      daysSinceLast: 10,
      status: 'active',
      expectedNext: '2026-12-27',
    });
    expect(customerReorder(orders(6, 30, 45), TODAY)!.status).toBe('due');
    expect(customerReorder(orders(6, 30, 61), TODAY)!.status).toBe('lapsed');
    expect(customerReorder(orders(6, 30, 400), TODAY)!.status).toBe('lost');
  });

  it('a new customer with one order uses the 45-day default', () => {
    const one = customerReorder([addDays(TODAY, -56)], TODAY)!;
    expect(one.usualGapDays).toBe(45);
    expect(one.status).toBe('active'); // 56 <= 56.25
    expect(customerReorder([addDays(TODAY, -57)], TODAY)!.status).toBe('due');
    expect(customerReorder([addDays(TODAY, -91)], TODAY)!.status).toBe('lapsed');
  });

  it('a long usual gap is capped at 120 days, so a 2-year silence is still lost', () => {
    const r = customerReorder(orders(4, 300, 700), TODAY)!;
    expect(r.usualGapDays).toBe(120);
    expect(r.status).toBe('lost');
    expect(customerReorder(orders(4, 300, 241), TODAY)!.status).toBe('lapsed'); // > 2 x 120
    expect(customerReorder(orders(4, 300, 240), TODAY)!.status).toBe('due');
  });

  it('ignores bad days, never goes negative and returns null without orders', () => {
    expect(customerReorder([], TODAY)).toBeNull();
    expect(customerReorder(['nope', null], TODAY)).toBeNull();
    const future = customerReorder(['2026-12-09'], TODAY)!;
    expect(future.daysSinceLast).toBe(0);
    expect(future.status).toBe('active');
  });
});

describe('stopped buying a family', () => {
  /** Every 30 days, the last order `lastAgo` days ago (20 orders). */
  const customer = (lastAgo = 0) => orders(20, 30, lastAgo);
  /** The customer's order days at least `minAgo` days ago, every `every`-th one counted from the oldest. */
  const boughtOn = (days: string[], minAgo: number, every = 1) =>
    days.filter((day, i) => daysBetween(day, TODAY) >= minAgo && i % every === 0);
  const check = (familyDays: string[], customerDays: string[]) =>
    stoppedBuyingFamily({ familyDays, customerDays, usualGapDays: usualGapDays(customerDays), today: TODAY });

  it('uses these rules', () => {
    expect(STOPPED_FAMILY_RULES).toEqual({ minFamilyOrders: 2, windowFactor: 2, minMissedOrders: 2, maxMissChance: 0.02 });
  });

  it('flags a family bought on every order, then not in 2 x gap while the customer still orders', () => {
    const days = customer();
    expect(check(boughtOn(days, 90), days)).toBe(true);
  });

  it('the window edge (exactly 2 x gap days) is not yet stopped', () => {
    const days = customer();
    expect(check(boughtOn(days, 60), days)).toBe(false);
  });

  it('does not flag a family bought only every 2nd or 3rd order after a few orders without it', () => {
    const days = customer();
    // every 2nd order, last bought 3 orders ago: (1 - 7/13)^3 is about 0.1
    expect(check(boughtOn(days, 90, 2).slice(-7), days)).toBe(false);
    // every 3rd order, last bought 4 orders ago
    expect(check(boughtOn(days, 120, 3), days)).toBe(false);
  });

  it('flags an every-2nd-order family once it was left out of many orders in a row', () => {
    const days = customer();
    // last bought 7 orders ago: (1 - 7/13)^7 is about 0.005
    expect(check(boughtOn(days, 180, 2).slice(-7), days)).toBe(true);
  });

  it('needs at least 2 orders of the family and 2 orders without it', () => {
    const days = customer();
    expect(check(boughtOn(days, 200).slice(-1), days)).toBe(false);
    expect(check(boughtOn(days, 200).slice(-2), days)).toBe(true);
    // one order without it after a long pause is not enough
    const paused = [...orders(10, 30, 100), addDays(TODAY, -5)];
    expect(check(orders(10, 30, 100), paused)).toBe(false);
  });

  it('is not flagged when the customer stopped ordering altogether', () => {
    expect(check(boughtOn(customer(61), 200), customer(61))).toBe(false);
    expect(check(boughtOn(customer(60), 200), customer(60))).toBe(true);
  });

  it('a family still bought on the last order is never stopped', () => {
    const days = customer(3);
    expect(check(days, days)).toBe(false);
  });

  it('counts the orders with and after the family', () => {
    const days = customer();
    expect(familyHabit(boughtOn(days, 90, 2).slice(-7), days)).toEqual({ familyOrders: 7, habitOrders: 13, missedOrders: 3 });
    // a family day missing from the customer days still counts as an order day
    expect(familyHabit(['2026-01-02', '2026-01-04'], ['2026-01-01', '2026-01-03', '2026-02-01'])).toEqual({
      familyOrders: 2,
      habitOrders: 3,
      missedOrders: 1,
    });
    expect(familyHabit([], days)).toEqual({ familyOrders: 0, habitOrders: 0, missedOrders: 0 });
  });
});

describe('trend', () => {
  it('is the change as a fraction, null without a previous amount', () => {
    expect(trendRatio(150, 100)).toBeCloseTo(0.5);
    expect(trendRatio(50, 100)).toBeCloseTo(-0.5);
    expect(trendRatio(0, 100)).toBe(-1);
    expect(trendRatio(100, 0)).toBeNull();
    expect(trendRatio(100, -20)).toBeNull();
    expect(trendRatio(Number.NaN, 10)).toBeNull();
  });
});

describe('sales periods', () => {
  it('are rolling windows ending today with a previous window of the same length', () => {
    expect(salesRange('12m', TODAY)).toEqual({
      period: '12m',
      from: '2025-12-08',
      to: '2026-12-08',
      prevFrom: '2024-12-08',
      prevTo: '2025-12-08',
      chartFrom: '2026-01-01',
    });
    expect(salesRange('3m', TODAY)).toMatchObject({ from: '2026-09-08', prevFrom: '2026-06-08', prevTo: '2026-09-08', chartFrom: '2026-10-01' });
    expect(salesRange('6m', TODAY)).toMatchObject({ from: '2026-06-08', chartFrom: '2026-07-01' });
  });

  it('all time has no start and no previous period', () => {
    expect(salesRange('all', TODAY)).toEqual({
      period: 'all',
      from: null,
      to: '2026-12-08',
      prevFrom: null,
      prevTo: null,
      chartFrom: null,
    });
  });

  it('handles month ends and year starts', () => {
    expect(salesRange('3m', '2026-05-31')).toMatchObject({ from: '2026-03-01', prevFrom: '2025-12-01', chartFrom: '2026-03-01' });
    expect(salesRange('12m', '2026-01-01')).toMatchObject({ from: '2025-01-02', to: '2026-01-02', chartFrom: '2025-02-01' });
  });
});

describe('sorting and filtering', () => {
  const c = (name: string, extra: Partial<SortableCustomer>): SortableCustomer => ({
    name,
    status: 'active',
    lastOrder: '2026-11-01',
    orders: 5,
    usualGapDays: 30,
    daysSinceLast: 10,
    revenue: 100,
    previousRevenue: 100,
    ...extra,
  });
  const rows = [
    c('Bloem', { status: 'active', revenue: 500 }),
    c('Anker', { status: 'lost', revenue: 900 }),
    c('Ceder', { status: 'due', daysSinceLast: 50 }),
    c('Duin', { status: 'due', daysSinceLast: 70 }),
    c('Eik', { status: 'lapsed', revenue: 50, previousRevenue: 400 }),
  ];

  it('status sort puts "time to reorder" first, the most overdue first within a status', () => {
    expect(sortCustomers(rows, 'status', 'asc').map((r) => r.name)).toEqual(['Duin', 'Ceder', 'Eik', 'Bloem', 'Anker']);
  });

  it('sorts by name, revenue and change both ways', () => {
    expect(sortCustomers(rows, 'name', 'asc').map((r) => r.name)).toEqual(['Anker', 'Bloem', 'Ceder', 'Duin', 'Eik']);
    expect(sortCustomers(rows, 'revenue', 'desc')[0].name).toBe('Anker');
    expect(sortCustomers(rows, 'change', 'asc')[0].name).toBe('Eik');
    expect(sortCustomers(rows, 'name', 'desc')[0].name).toBe('Eik');
  });

  it('does not change the input', () => {
    const copy = [...rows];
    sortCustomers(rows, 'name', 'asc');
    expect(rows).toEqual(copy);
  });

  it('filters and counts by status', () => {
    expect(filterByStatus(rows, 'due').map((r) => r.name)).toEqual(['Ceder', 'Duin']);
    expect(filterByStatus(rows, 'all')).toHaveLength(5);
    expect(countByStatus(rows)).toEqual({ active: 1, due: 2, lapsed: 1, lost: 1 });
  });

  it('product sort keeps a missing trend or last-sold day last in both directions', () => {
    const p = (name: string, extra: Partial<SortableProduct>): SortableProduct => ({
      name,
      revenue: 10,
      units: 1,
      customers: 1,
      lastSold: '2026-10-01',
      trend: 0,
      ...extra,
    });
    const items = [p('A', { trend: null }), p('B', { trend: 0.5 }), p('C', { trend: -0.2 })];
    expect(sortProducts(items, 'trend', 'desc').map((x) => x.name)).toEqual(['B', 'C', 'A']);
    expect(sortProducts(items, 'trend', 'asc').map((x) => x.name)).toEqual(['C', 'B', 'A']);
    const dated = [p('A', { lastSold: null }), p('B', { lastSold: '2026-01-01' }), p('C', { lastSold: '2026-06-01' })];
    expect(sortProducts(dated, 'last', 'desc').map((x) => x.name)).toEqual(['C', 'B', 'A']);
    const money = [p('A', { revenue: 5 }), p('B', { revenue: 50, units: 1 }), p('C', { revenue: 20, units: 9 })];
    expect(sortProducts(money, 'revenue', 'desc').map((x) => x.name)).toEqual(['B', 'C', 'A']);
    expect(sortProducts(money, 'units', 'desc')[0].name).toBe('C');
    expect(sortProducts(money, 'name', 'asc').map((x) => x.name)).toEqual(['A', 'B', 'C']);
  });
});
