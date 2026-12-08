// Today list v2 rules: new_salon (second-order follow-up), running_low (product level), the outcome
// "Sent a message", the "What worked" stats grouping and the ?stats= window. v1 rules: today-logic.test.ts.

import { describe, expect, it } from 'vitest';
import { addDays, customerReorder } from '@/lib/sales-logic';
import {
  CONTACT_OUTCOME_LABELS,
  CONTACT_OUTCOMES,
  MESSAGED_MISSING_TEXT,
  REASON_KINDS,
  REASON_LABELS,
  TODAY_RULES,
  buildTodayTasks,
  groupWorkedRows,
  hideUntilFor,
  lastContactText,
  newSalonReason,
  noAnswerStreak,
  parseContactInput,
  parseStatsDays,
  productGapDays,
  reasonLines,
  reasonText,
  reorderReason,
  runningLowReasons,
  stoppedFamilies,
  stoppedFamilyReasons,
  weeksText,
  wholeEuros,
  withRunningLowFirst,
  workedReasonLabel,
  type OrderDay,
  type ProductDayLine,
  type RunningLowReason,
  type SuggestedProduct,
  type TodayReason,
  type TodayCustomerInput,
} from '@/lib/today-logic';

const TODAY = '2026-12-08';
const ago = (n: number) => addDays(TODAY, -n);

/** `count` order days `gap` days apart, the last one `lastAgo` days before TODAY (oldest first). */
function days(count: number, gap: number, lastAgo = 0): string[] {
  return Array.from({ length: count }, (_, i) => ago(lastAgo + (count - 1 - i) * gap));
}

function line(day: string, product: string, family: string, quantity: number, revenue: number, productId: number | null = null, needsReview = false): ProductDayLine {
  return { day, productId, product, family, quantity, revenue, needsReview };
}

const orderDays = (list: string[], amount = 100): OrderDay[] => list.map((day) => ({ day, amount }));

function customer(key: string, name: string, orderDayList: string[], revenue12m: number): TodayCustomerInput {
  return { ...customerReorder(orderDayList, TODAY)!, key, name, code: key, href: `/customers/${key}`, revenue12m };
}

const empty = { crm: new Map(), contacts: new Map() };

describe('new_salon (second-order follow-up)', () => {
  it('one order day 14..60 days ago, worth the first order x 0.6 (one-off)', () => {
    expect(TODAY_RULES).toMatchObject({ newSalonFromDays: 14, newSalonUntilDays: 60, newSalonFactor: 0.6 });
    expect(newSalonReason([{ day: ago(20), amount: 420 }], null, TODAY)).toEqual({
      kind: 'new_salon',
      value: 252,
      firstOrder: ago(20),
      firstAmount: 420,
      daysSinceFirst: 20,
    });
    expect(newSalonReason([{ day: ago(13), amount: 420 }], null, TODAY)).toBeNull();
    expect(newSalonReason([{ day: ago(14), amount: 420 }], null, TODAY)?.daysSinceFirst).toBe(14);
    expect(newSalonReason([{ day: ago(60), amount: 420 }], null, TODAY)?.daysSinceFirst).toBe(60);
    expect(newSalonReason([{ day: ago(61), amount: 420 }], null, TODAY)).toBeNull();
  });

  it('only with exactly one real order day: a return day does not count, a second order does', () => {
    expect(newSalonReason([{ day: ago(30), amount: 420 }, { day: ago(10), amount: -50 }], null, TODAY)?.firstAmount).toBe(420);
    expect(newSalonReason([{ day: ago(40), amount: 420 }, { day: ago(20), amount: 90 }], null, TODAY)).toBeNull();
    // two invoices on the same day are one order day
    expect(newSalonReason([{ day: ago(30), amount: 300 }, { day: ago(30), amount: 120 }], null, TODAY)?.value).toBe(252);
    expect(newSalonReason([{ day: ago(30), amount: 0 }], null, TODAY)).toBeNull();
    expect(newSalonReason([], null, TODAY)).toBeNull();
  });

  it('never together with a reorder reason', () => {
    const reorder = reorderReason(customerReorder([ago(58)], TODAY)!, 100)!;
    expect(reorder.status).toBe('due');
    expect(newSalonReason([{ day: ago(58), amount: 420 }], reorder, TODAY)).toBeNull();
  });

  it('on the list: new_salon until the default gap makes them due, then reorder takes over (no double count)', () => {
    const build = (n: number) =>
      buildTodayTasks({
        today: TODAY,
        customers: [customer('N1', 'New Salon', [ago(n)], 420)],
        orders: new Map([['N1', [{ day: ago(n), amount: 420 }]]]),
        lines: new Map(),
        ...empty,
      }).tasks;
    expect(build(10)).toEqual([]);
    const fresh = build(30);
    expect(fresh[0].reasons.map((r) => r.kind)).toEqual(['new_salon']);
    expect(fresh[0].score).toBe(252);
    expect(fresh[0].status).toBe('active');
    expect(build(56)[0].reasons.map((r) => r.kind)).toEqual(['new_salon']);
    // 45-day default gap x 1.25: from day 57 the salon is due, and the reorder reason replaces new_salon
    expect(build(57)[0].reasons.map((r) => r.kind)).toEqual(['reorder']);
  });

  it('wording', () => {
    const text = reasonText({ kind: 'new_salon', value: 252, firstOrder: '2026-11-03', firstAmount: 420, daysSinceFirst: 35 }, TODAY);
    expect(text).toBe(`New salon: first order on 3 Nov (${wholeEuros(420)}). Check how it went and help them to a second order.`);
    expect(REASON_LABELS.new_salon).toBe('New salon');
  });
});

describe('running_low (product level)', () => {
  // A customer ordering every 14 days, the last order 2 days ago; product P every 28 days, last bought 50 days ago.
  const customerDays = days(10, 14, 2);
  const pDays = [ago(162), ago(134), ago(106), ago(78), ago(50)];
  const pLines = pDays.map((day) => line(day, 'MOOD COLOR CREAM 8/43', 'MOOD COLOR CREAM', 6, 60, 7));

  it('the product gap is the median gap between its order days, clamped 14..180', () => {
    expect(productGapDays(pDays)).toBe(28);
    expect(productGapDays([ago(14), ago(7), ago(0)])).toBe(14);
    expect(productGapDays([ago(800), ago(400), ago(0)])).toBe(180);
    expect(productGapDays([ago(1)])).toBeNull();
  });

  it('more than 1.4 x its own gap since it was last bought, while the customer ordered something else since', () => {
    const [reason] = runningLowReasons(pLines, customerDays, 'active', new Set(), TODAY);
    expect(reason).toEqual<RunningLowReason>({
      kind: 'running_low',
      value: 17.5, // 5 x 60 in the 12 months before it was last bought / 12 x 0.7
      productId: 7,
      product: 'MOOD COLOR CREAM 8/43',
      family: 'MOOD COLOR CREAM',
      usualGapDays: 28,
      lastBought: ago(50),
      daysSinceBought: 50,
      typicalQuantity: 6,
      yearRevenue: 300,
    });
  });

  it('not before 1.4 x the gap, not after 3 x the gap (switched or stopped by then)', () => {
    const shifted = (lastAgo: number) => [4, 3, 2, 1, 0].map((i) => line(ago(lastAgo + i * 28), 'P', 'F', 1, 10, 1));
    const orders = [ago(1)];
    expect(runningLowReasons(shifted(39), orders, 'active', new Set(), TODAY)).toEqual([]); // 39 <= 39.2
    expect(runningLowReasons(shifted(40), orders, 'active', new Set(), TODAY)).toHaveLength(1);
    expect(runningLowReasons(shifted(84), orders, 'active', new Set(), TODAY)).toHaveLength(1); // 3 x 28
    expect(runningLowReasons(shifted(85), orders, 'active', new Set(), TODAY)).toEqual([]);
  });

  it('skipped: nothing else ordered since, fewer than 3 order days, unchecked products, a stopped family, no revenue', () => {
    // the customer's last order is the day the product was last bought: just late (reorder covers it)
    expect(runningLowReasons(pLines, [...pDays], 'active', new Set(), TODAY)).toEqual([]);
    expect(runningLowReasons(pLines.slice(-2), customerDays, 'active', new Set(), TODAY)).toEqual([]);
    const unchecked = pLines.map((l, i) => (i === 0 ? { ...l, needsReview: true } : l));
    expect(runningLowReasons(unchecked, customerDays, 'active', new Set(), TODAY)).toEqual([]);
    expect(runningLowReasons(pLines, customerDays, 'active', new Set(['MOOD COLOR CREAM']), TODAY)).toEqual([]);
    expect(runningLowReasons(pLines.map((l) => ({ ...l, revenue: 0 })), customerDays, 'active', new Set(), TODAY)).toEqual([]);
  });

  it('skipped while an unchecked line is newer than the last purchase (maybe the same product under a new spelling)', () => {
    // bought again yesterday, read as a new unchecked product (or no product match: product_id null)
    const respelled = line(ago(1), 'MOOD COLOR CREAM 8/43 100 ML', 'MOOD COLOR CREAM', 6, 60, 70);
    const noMatch = { ...line(ago(1), 'mood colr creme 8/43', 'OTHER', 6, 60, null), needsReview: true };
    expect(runningLowReasons([...pLines, { ...respelled, needsReview: true }], customerDays, 'active', new Set(), TODAY)).toEqual([]);
    expect(runningLowReasons([...pLines, noMatch], customerDays, 'active', new Set(), TODAY)).toEqual([]);
    // an unchecked line before the last purchase, a checked one after it, or an unchecked return do not pause it
    const older = { ...line(ago(60), 'NEW SPELLING', 'MOOD COLOR CREAM', 6, 60, 71), needsReview: true };
    const unReturn = { ...line(ago(1), 'NEW SPELLING', 'MOOD COLOR CREAM', -1, -10, 71), needsReview: true };
    expect(runningLowReasons([...pLines, older], customerDays, 'active', new Set(), TODAY)).toHaveLength(1);
    expect(runningLowReasons([...pLines, respelled], customerDays, 'active', new Set(), TODAY)).toHaveLength(1);
    expect(runningLowReasons([...pLines, unReturn], customerDays, 'active', new Set(), TODAY)).toHaveLength(1);
    // and on the list the salon has no running_low reason
    const { tasks } = buildTodayTasks({
      today: TODAY,
      customers: [customer('R2', 'Respelled Salon', customerDays, 2400)],
      orders: new Map([['R2', orderDays(customerDays)]]),
      lines: new Map([['R2', [...pLines, { ...respelled, needsReview: true }]]]),
      ...empty,
    });
    expect(tasks.flatMap((t) => t.reasons).some((r) => r.kind === 'running_low')).toBe(false);
  });

  it('only for customers who are active or due (lapsed: the reorder reason covers it)', () => {
    expect(runningLowReasons(pLines, customerDays, 'due', new Set(), TODAY)).toHaveLength(1);
    expect(runningLowReasons(pLines, customerDays, 'lapsed', new Set(), TODAY)).toEqual([]);
    expect(runningLowReasons(pLines, customerDays, 'lost', new Set(), TODAY)).toEqual([]);
  });

  it('at most 3 per customer, most value first; the 12 months before the last purchase count', () => {
    const product = (id: number, revenue: number) => pDays.map((day) => line(day, `P${id}`, `F${id}`, 1, revenue, id));
    const lines = [...product(1, 10), ...product(2, 40), ...product(3, 20), ...product(4, 30)];
    const reasons = runningLowReasons(lines, customerDays, 'active', new Set(), TODAY);
    expect(reasons.map((r) => r.product)).toEqual(['P2', 'P4', 'P3']);
    // a purchase more than 12 months before the last one is not in the value
    const old = [line(ago(50 + 400), 'MOOD COLOR CREAM 8/43', 'MOOD COLOR CREAM', 6, 1000, 7), ...pLines];
    expect(runningLowReasons(old, customerDays, 'active', new Set(), TODAY)[0].yearRevenue).toBe(300);
    // the value does not depend on the order of the rows (float noise)
    const noisy = [0.1, 0.2, 0.3, 0.7, 0.05].map((revenue, i) => line(pDays[i], 'X', 'FX', 1, revenue, 9));
    const a = runningLowReasons(noisy, customerDays, 'active', new Set(), TODAY)[0];
    const b = runningLowReasons([...noisy].reverse(), customerDays, 'active', new Set(), TODAY)[0];
    expect(a.yearRevenue).toBe(1.35);
    expect(a.value).toBe(b.value);
  });

  it('never counted twice with stopped_family: a product of a stopped family is left to that reason', () => {
    // family F bought on every order until 30 days ago, then left out of the last 2 orders: stopped
    const cDays = days(10, 14, 2);
    const fDays = cDays.slice(0, 8);
    const lines = [
      ...fDays.map((day) => line(day, 'F PRODUCT', 'F', 2, 50, 1)),
      ...cDays.map((day) => line(day, 'G PRODUCT', 'G', 1, 20, 2)),
    ];
    const stopped = stoppedFamilies(lines, cDays, 14, TODAY);
    expect(stoppedFamilyReasons(stopped, 'active').map((s) => s.family)).toEqual(['F']);
    // on its own the product would be running low ...
    expect(runningLowReasons(lines, cDays, 'active', new Set(), TODAY).map((r) => r.product)).toEqual(['F PRODUCT']);
    // ... but on the list only the stopped family is a reason
    const { tasks } = buildTodayTasks({
      today: TODAY,
      customers: [customer('S1', 'Stopped Salon', cDays, 2400)],
      orders: new Map([['S1', orderDays(cDays)]]),
      lines: new Map([['S1', lines]]),
      ...empty,
    });
    expect(tasks[0].reasons.map((r) => r.kind)).toEqual(['stopped_family']);
  });

  it('on the list: a reason of its own, and the product comes first in the suggested order, marked', () => {
    const other = customerDays.map((day) => line(day, 'SHAMPOO', 'CARE', 2, 30, 2));
    const { tasks } = buildTodayTasks({
      today: TODAY,
      customers: [customer('R1', 'Running Salon', customerDays, 2400)],
      orders: new Map([['R1', orderDays(customerDays)]]),
      lines: new Map([['R1', [...other, ...pLines]]]),
      ...empty,
    });
    expect(tasks[0].status).toBe('active');
    expect(tasks[0].reasons.map((r) => r.kind)).toEqual(['running_low']);
    expect(tasks[0].score).toBe(17.5);
    expect(tasks[0].suggested.usual.map((p) => [p.name, p.runningLow ?? false])).toEqual([
      ['MOOD COLOR CREAM 8/43', true],
      ['SHAMPOO', false],
    ]);
    // the light path (badge, snapshot) has the same reasons and score
    const light = buildTodayTasks({
      today: TODAY,
      customers: [customer('R1', 'Running Salon', customerDays, 2400)],
      orders: new Map([['R1', orderDays(customerDays)]]),
      lines: new Map([['R1', [...other, ...pLines]]]),
      withSuggestions: false,
      ...empty,
    }).tasks;
    expect(light[0].reasons).toEqual(tasks[0].reasons);
    expect(light[0].suggested.usual).toEqual([]);
  });

  it('withRunningLowFirst: marks a usual product, adds one bought before the last 6 orders, keeps max 6', () => {
    const product = (name: string, id: number): SuggestedProduct => ({
      productId: id,
      name,
      family: 'F',
      times: 3,
      outOf: 6,
      typicalQuantity: 2,
      lastBought: ago(10),
      needsReview: false,
    });
    const usual = ['A', 'B', 'C', 'D', 'E', 'F'].map((name, i) => product(name, i + 1));
    const low = (name: string, productId: number, lastBought: string): RunningLowReason => ({
      kind: 'running_low',
      value: 5,
      productId,
      product: name,
      family: 'F',
      usualGapDays: 28,
      lastBought,
      daysSinceBought: 60,
      typicalQuantity: 4,
      yearRevenue: 100,
    });
    const result = withRunningLowFirst(usual, [low('B', 2, ago(10)), low('Z', 99, ago(200))], days(10, 14, 2));
    expect(result.map((p) => p.name)).toEqual(['B', 'Z', 'A', 'C', 'D', 'E']);
    expect(result[0]).toEqual({ ...usual[1], runningLow: true });
    expect(result[1]).toMatchObject({ name: 'Z', runningLow: true, times: 0, outOf: 6, typicalQuantity: 4, needsReview: false });
    expect(result[2].runningLow).toBeUndefined();
    expect(withRunningLowFirst(usual, [], [])).toEqual(usual);
  });

  it('wording', () => {
    const reason: RunningLowReason = {
      kind: 'running_low',
      value: 20,
      productId: 7,
      product: 'MOOD COLOR CREAM 8/43',
      family: 'MOOD COLOR CREAM',
      usualGapDays: 35,
      lastBought: ago(63),
      daysSinceBought: 63,
      typicalQuantity: 6,
      yearRevenue: 300,
    };
    // no full stop, like the other reason lines
    expect(reasonText(reason, TODAY)).toBe('Probably running low on MOOD COLOR CREAM 8/43: usually every 5 weeks, last bought 9 weeks ago');
    // more running-low products share one line, right after the first
    const unpaid: TodayReason = {
      kind: 'unpaid',
      value: 50,
      overdueAmount: 200,
      overdueInvoices: 1,
      overdueOtherInvoices: 0,
      otherCurrencies: [],
      reminders: 1,
      needsCall: false,
    };
    const lines = reasonLines([reason, { ...reason, product: 'B 7/1' }, unpaid, { ...reason, product: 'C 6/0' }], TODAY);
    expect(lines.map((l) => l.text)).toEqual([
      'Probably running low on MOOD COLOR CREAM 8/43: usually every 5 weeks, last bought 9 weeks ago',
      'Also running low: B 7/1, C 6/0',
      reasonText(unpaid, TODAY),
    ]);
    expect(lines.map((l) => l.money)).toEqual([false, false, true]);
    expect(reasonLines([unpaid, reason], TODAY).map((l) => l.kind)).toEqual(['unpaid', 'running_low']);
    expect(reasonLines([], TODAY)).toEqual([]);
    expect(weeksText(14)).toBe('2 weeks');
    expect(weeksText(3)).toBe('1 week');
    expect(REASON_LABELS.running_low).toBe('Running low');
  });
});

describe('outcome "Sent a message"', () => {
  it('is an outcome that hides the salon for 4 days', () => {
    expect(CONTACT_OUTCOMES).toContain('messaged');
    expect(CONTACT_OUTCOME_LABELS.messaged).toBe('Sent a message');
    expect(TODAY_RULES.hideDays.messaged).toBe(4);
    expect(hideUntilFor('messaged', TODAY)).toBe('2026-12-12');
    // it is not a "no answer": the streak stops there
    expect(noAnswerStreak([{ outcome: 'no_answer' }, { outcome: 'messaged' }, { outcome: 'no_answer' }])).toBe(1);
    expect(noAnswerStreak([{ outcome: 'messaged' }, { outcome: 'no_answer' }])).toBe(0);
    expect(lastContactText({ outcome: 'messaged', day: '2026-12-07', noAnswerStreak: 0 }, TODAY)).toBe('Sent a message yesterday');
  });

  it('the action input accepts it', () => {
    expect(parseContactInput({ customerKey: 'K1', outcome: 'messaged', note: '' }, TODAY)).toEqual({
      ok: true,
      value: { customerKey: 'K1', outcome: 'messaged', note: null, snoozeUntil: null },
    });
  });

  it('has a clear text for a database without update 005', () => {
    expect(MESSAGED_MISSING_TEXT).toBe('Sent a message needs database update 005. Log it as Talked for now.');
  });
});

describe('"What worked" stats', () => {
  it('splits the grouped rows into outcome, reason and person tables, most calls first', () => {
    const worked = groupWorkedRows([
      { dim: 'outcome', key: 'called', calls: 4, ordered: 1 },
      { dim: 'outcome', key: 'messaged', calls: '6', ordered: '3' },
      { dim: 'outcome', key: 'snoozed_or_unknown', calls: 2, ordered: 0 },
      { dim: 'reason', key: 'reorder', calls: 5, ordered: 2 },
      { dim: 'reason', key: 'none', calls: 1, ordered: 0 },
      { dim: 'reason', key: 'running_low', calls: 5, ordered: 4 },
      { dim: 'reason', key: null, calls: 1, ordered: 1 },
      { dim: 'person', key: 'ann', calls: 7, ordered: 3 },
      { dim: 'person', key: '', calls: 3, ordered: 9 },
      { dim: 'person', key: 'zero', calls: 0, ordered: 0 },
      { dim: 'other', key: 'x', calls: 1, ordered: 1 },
    ]);
    expect(worked.byOutcome).toEqual([
      { key: 'messaged', calls: 6, ordered: 3 },
      { key: 'called', calls: 4, ordered: 1 },
    ]);
    expect(worked.byReason).toEqual([
      { key: 'running_low', calls: 5, ordered: 4 },
      { key: 'reorder', calls: 5, ordered: 2 },
      { key: 'none', calls: 1, ordered: 1 },
      { key: 'none', calls: 1, ordered: 0 },
    ]);
    // ordered never above calls; an unknown person is ''
    expect(worked.byPerson).toEqual([
      { key: 'ann', calls: 7, ordered: 3 },
      { key: '', calls: 3, ordered: 3 },
    ]);
    expect(groupWorkedRows([])).toEqual({ byOutcome: [], byReason: [], byPerson: [] });
  });

  it('labels every reason kind', () => {
    for (const kind of REASON_KINDS) expect(workedReasonLabel(kind)).toBe(REASON_LABELS[kind]);
    expect(workedReasonLabel('none')).toBe('No reason saved');
    expect(workedReasonLabel('future_kind')).toBe('future_kind');
  });

  it('the window is 30 days, or 90 with ?stats=90', () => {
    expect(parseStatsDays(undefined)).toBe(30);
    expect(parseStatsDays('90')).toBe(90);
    expect(parseStatsDays(['90', '30'])).toBe(90);
    expect(parseStatsDays('30')).toBe(30);
    expect(parseStatsDays('60')).toBe(30);
    expect(parseStatsDays('9e1')).toBe(30);
    expect(parseStatsDays(null)).toBe(30);
  });
});
