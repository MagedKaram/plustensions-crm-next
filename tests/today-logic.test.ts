import { describe, expect, it } from 'vitest';
import { addDays, customerReorder } from '@/lib/sales-logic';
import {
  CONTACT_OUTCOMES,
  TODAY_EMPTY_TEXT,
  TODAY_RULES,
  buildTodayTasks,
  contactState,
  daysAgoText,
  familyRevenueByCustomer,
  hideUntilFor,
  isMoneyReason,
  isTask,
  lastContactText,
  median,
  monthlyValue,
  monthsActive,
  noAnswerStreak,
  parseContactInput,
  promisedReason,
  reasonText,
  reorderChance,
  reorderReason,
  shrinkingReason,
  snoozeError,
  snoozeRange,
  orderedAfterPromise,
  sortTasks,
  stoppedFamilies,
  stoppedFamilyReasons,
  taskScore,
  todayEmptyText,
  todaySummary,
  tryFamilies,
  unpaidReason,
  usualProducts,
  wholeEuros,
  type ContactOutcome,
  type ContactRecord,
  type CustomerCrm,
  type OrderDay,
  type ProductDayLine,
  type TodayCustomerInput,
  type TodayReason,
} from '@/lib/today-logic';

const TODAY = '2026-12-07';

/** `count` order days `gap` days apart, the last one `lastAgo` days before TODAY (oldest first). */
function days(count: number, gap: number, lastAgo = 0): string[] {
  return Array.from({ length: count }, (_, i) => addDays(TODAY, -lastAgo - (count - 1 - i) * gap));
}

function line(day: string, product: string, family: string, quantity: number, revenue: number, productId: number | null = null): ProductDayLine {
  return { day, productId, product, family, quantity, revenue };
}

let nextId = 1;
function contact(outcome: ContactOutcome, day: string, hideUntil: string, extra: Partial<ContactRecord> = {}): ContactRecord {
  return {
    id: nextId++,
    customerKey: 'DEV9001',
    customerName: 'Salon Test',
    outcome,
    note: null,
    hideUntil,
    day,
    createdAt: `${day}T10:00:00.000Z`,
    createdBy: 'tester',
    reasons: [],
    valueAtRisk: null,
    ...extra,
  };
}

describe('value at risk', () => {
  it('chance is 1 up to twice the usual gap, then falls in a line to 0.2 at eight times, never lower', () => {
    expect(reorderChance(0)).toBe(1);
    expect(reorderChance(1.5)).toBe(1);
    expect(reorderChance(2)).toBe(1);
    expect(reorderChance(5)).toBeCloseTo(0.6, 10);
    expect(reorderChance(8)).toBeCloseTo(0.2, 10);
    expect(reorderChance(20)).toBe(0.2);
    expect(reorderChance(Number.NaN)).toBe(1);
  });

  it('monthly value divides the last 12 months by the months since the first order, clamped 1..12', () => {
    expect(monthsActive(addDays(TODAY, -10), TODAY)).toBe(1);
    expect(monthsActive(addDays(TODAY, -800), TODAY)).toBe(12);
    expect(monthsActive(addDays(TODAY, -Math.round(TODAY_RULES.daysPerMonth * 3)), TODAY)).toBeCloseTo(3, 1);
    expect(monthlyValue(1200, addDays(TODAY, -800), TODAY)).toBe(100);
    expect(monthlyValue(300, addDays(TODAY, -5), TODAY)).toBe(300);
    expect(monthlyValue(-50, addDays(TODAY, -800), TODAY)).toBe(0);
  });

  it('median of a list', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('reorder reason: due is worth the whole monthly value, lapsed less, active and lost nothing', () => {
    const due = customerReorder(days(5, 30, 50), TODAY)!;
    expect(due.status).toBe('due');
    expect(reorderReason(due, 300)).toMatchObject({ kind: 'reorder', value: 300, status: 'due', daysPastUsual: 20, chance: 1 });
    const lapsed = customerReorder(days(5, 30, 150), TODAY)!; // r = 5
    expect(lapsed.status).toBe('lapsed');
    expect(reorderReason(lapsed, 300)?.value).toBe(180);
    expect(reorderReason(customerReorder(days(5, 30, 10), TODAY)!, 300)).toBeNull();
    expect(reorderReason(customerReorder(days(5, 30, 400), TODAY)!, 300)).toBeNull();
  });

  it('stopped family: 12 months of its revenue before it was last bought / 12 x 0.8, active or due only, max 3', () => {
    const orderDays = days(12, 30, 5);
    const lines = orderDays.flatMap((day, i) => [
      line(day, 'GLOSS SHAMPOO 1L', 'GLOSS SHAMPOO', 2, 50, 1),
      ...(i < 8 ? [line(day, 'TEST COLOR 7/1', 'TEST COLOR', 6, 100, 2), line(day, 'TEST COLOR 8/0', 'TEST COLOR', 4, 20, 3)] : []),
    ]);
    const stopped = stoppedFamilies(lines, orderDays, 30, TODAY);
    expect(stopped).toEqual([{ family: 'TEST COLOR', lastBought: orderDays[7], yearRevenue: 960, typicalQuantity: 10 }]);
    expect(stoppedFamilyReasons(stopped, 'active')).toEqual([
      { kind: 'stopped_family', value: 64, family: 'TEST COLOR', lastBought: orderDays[7], yearRevenue: 960 },
    ]);
    expect(stoppedFamilyReasons(stopped, 'due')).toHaveLength(1);
    expect(stoppedFamilyReasons(stopped, 'lapsed')).toEqual([]);
    const many = ['A', 'B', 'C', 'D'].map((family, i) => ({ family, lastBought: orderDays[2], yearRevenue: 120 * (i + 1), typicalQuantity: 1 }));
    expect(stoppedFamilyReasons(many, 'active').map((r) => r.family)).toEqual(['D', 'C', 'B']);
  });

  it('shrinking: the last two orders below 60 % of the usual order', () => {
    const amounts = [400, 420, 440, 400, 180, 180];
    const orders: OrderDay[] = days(6, 30, 5).map((day, i) => ({ day, amount: amounts[i] }));
    expect(shrinkingReason(orders, 'active', 30)).toEqual({ kind: 'shrinking', value: 138, recentMean: 180, usualMedian: 410 });
    // value scales with the order rhythm: every 15 days = twice a month
    expect(shrinkingReason(orders, 'due', 15)?.value).toBe(276);
    expect(shrinkingReason(orders, 'lapsed', 30)).toBeNull();
    expect(shrinkingReason(orders.slice(-3), 'active', 30)).toBeNull();
    const fine = orders.map((o, i) => (i >= 4 ? { ...o, amount: 300 } : o));
    expect(shrinkingReason(fine, 'active', 30)).toBeNull();
  });

  it('shrinking: a return or credit day is not an order', () => {
    const orderDays = days(7, 15, 2);
    // usual orders of about 400, the last real one 380, then a return of -120 a few days later
    const amounts = [400, 410, 390, 400, 420, 380, -120];
    const orders: OrderDay[] = orderDays.map((day, i) => ({ day, amount: amounts[i] }));
    expect(shrinkingReason(orders, 'active', 30)).toBeNull();
    // a zero day is not an order either
    expect(shrinkingReason([...orders.slice(0, 6), { day: orderDays[6], amount: 0 }], 'active', 30)).toBeNull();
    // real small orders are still found, a return before them does not drag the usual order down
    const shrinking: OrderDay[] = [400, -300, 420, 400, 410, 150, 170].map((amount, i) => ({ day: orderDays[i], amount }));
    expect(shrinkingReason(shrinking, 'active', 30)).toMatchObject({ recentMean: 160, usualMedian: 405 });
  });

  it('unpaid: a quarter of the overdue amount; alone it is only a task when an invoice needs a call', () => {
    const crm: CustomerCrm = { phone: null, overdueAmount: 640, overdueInvoices: 2, reminders: 3, needsCall: false };
    const reason = unpaidReason(crm)!;
    expect(reason).toEqual({
      kind: 'unpaid',
      value: 160,
      overdueAmount: 640,
      overdueInvoices: 2,
      overdueOtherInvoices: 0,
      otherCurrencies: [],
      reminders: 3,
      needsCall: false,
    });
    expect(isTask([reason])).toBe(false);
    expect(isTask([{ ...reason, needsCall: true }])).toBe(true);
    expect(unpaidReason({ ...crm, overdueInvoices: 0, overdueAmount: 0 })).toBeNull();
    expect(unpaidReason({ ...crm, overdueInvoices: 0, overdueAmount: 0, needsCall: true })?.value).toBe(0);
    expect(unpaidReason(null)).toBeNull();
    expect(isMoneyReason(reason)).toBe(true);
  });

  it('promised: 90 % of the monthly value', () => {
    expect(promisedReason('2026-12-01', 200)).toEqual({ kind: 'promised', value: 180, promisedOn: '2026-12-01' });
    expect(promisedReason(null, 200)).toBeNull();
  });

  it('score is the sum of the reason values in cents', () => {
    expect(taskScore([{ value: 0.1 }, { value: 0.2 }, { value: 10 }])).toBe(10.3);
    expect(taskScore([])).toBe(0);
  });
});

describe('hide rules', () => {
  it('each outcome hides for its own number of days', () => {
    expect(hideUntilFor('ordered', TODAY)).toBe('2026-12-17');
    expect(hideUntilFor('will_order', TODAY)).toBe('2026-12-12');
    expect(hideUntilFor('called', TODAY)).toBe('2026-12-14');
    expect(hideUntilFor('no_answer', TODAY)).toBe('2026-12-09');
    expect(hideUntilFor('not_interested', TODAY)).toBe('2027-01-21');
    expect(hideUntilFor('snoozed', TODAY, { snoozeUntil: '2026-12-20' })).toBe('2026-12-20');
  });

  it('the third "no answer" in a row hides for 7 days instead of 2', () => {
    expect(hideUntilFor('no_answer', TODAY, { previousNoAnswerStreak: 1 })).toBe('2026-12-09');
    expect(hideUntilFor('no_answer', TODAY, { previousNoAnswerStreak: 2 })).toBe('2026-12-14');
    expect(hideUntilFor('no_answer', TODAY, { previousNoAnswerStreak: 5 })).toBe('2026-12-14');
    expect(hideUntilFor('called', TODAY, { previousNoAnswerStreak: 5 })).toBe('2026-12-14');
  });

  it('counts "no answer" in a row from the newest contact', () => {
    const outcomes = (list: ContactOutcome[]) => list.map((outcome) => ({ outcome }));
    expect(noAnswerStreak(outcomes(['no_answer', 'no_answer', 'called', 'no_answer']))).toBe(2);
    expect(noAnswerStreak(outcomes(['called', 'no_answer']))).toBe(0);
    expect(noAnswerStreak([])).toBe(0);
  });

  it('a snooze must be 1..90 days ahead', () => {
    expect(snoozeRange(TODAY)).toEqual({ min: '2026-12-08', defaultDay: '2026-12-14', max: '2027-03-07' });
    expect(snoozeError('2026-12-08', TODAY)).toBeNull();
    expect(snoozeError('2027-03-07', TODAY)).toBeNull();
    expect(snoozeError(TODAY, TODAY)).toMatch(/between tomorrow/);
    expect(snoozeError('2027-03-08', TODAY)).toMatch(/90 days/);
    expect(snoozeError('2026-02-30', TODAY)).toMatch(/Pick the day/);
    expect(snoozeError(null, TODAY)).toMatch(/Pick the day/);
    expect(() => hideUntilFor('snoozed', TODAY)).toThrow();
    expect(() => hideUntilFor('snoozed', TODAY, { snoozeUntil: '2027-06-01' })).toThrow();
  });

  it('hidden while today is before hide_until of the latest contact', () => {
    const latest = contact('called', '2026-12-05', '2026-12-12');
    expect(contactState([latest], '2026-11-01', TODAY)).toMatchObject({ hidden: true, orderedSince: false, promisedOn: null });
    expect(contactState([latest], '2026-11-01', '2026-12-12').hidden).toBe(false);
    // only the newest contact counts
    const older = contact('not_interested', '2026-11-20', '2027-01-04');
    expect(contactState([contact('no_answer', '2026-12-01', '2026-12-03'), older], '2026-11-01', TODAY).hidden).toBe(false);
    expect(contactState([], '2026-11-01', TODAY)).toEqual({ latest: null, noAnswerStreak: 0, orderedSince: false, hidden: false, promisedOn: null });
  });

  it('an invoice dated after the contact day clears the hide; one on the same day does not', () => {
    const latest = contact('not_interested', '2026-12-01', '2027-01-15');
    expect(contactState([latest], '2026-12-02', TODAY)).toMatchObject({ hidden: false, orderedSince: true });
    expect(contactState([latest], '2026-12-01', TODAY)).toMatchObject({ hidden: true, orderedSince: false });
  });

  it('"will order" turns into a promise once its hide day passed without an order', () => {
    const promise = contact('will_order', '2026-12-01', '2026-12-06');
    expect(contactState([promise], '2026-11-20', TODAY).promisedOn).toBe('2026-12-01');
    expect(contactState([promise], '2026-11-20', '2026-12-05')).toMatchObject({ hidden: true, promisedOn: null });
    expect(contactState([promise], '2026-12-03', TODAY)).toMatchObject({ hidden: false, promisedOn: null });
    expect(contactState([contact('called', '2026-12-02', '2026-12-04'), promise], '2026-11-20', TODAY).promisedOn).toBeNull();
  });

  it('an order on the day of the "will order" call keeps the promise (but does not clear a hide)', () => {
    const promise = contact('will_order', '2026-12-01', '2026-12-06');
    // ordered that afternoon, invoice dated 1 Dec: no "said they would order" five days later
    expect(contactState([promise], '2026-12-01', TODAY)).toMatchObject({ hidden: false, promisedOn: null });
    // the hide rule stays strict: a same-day order does not bring a salon back right after "Ordered"
    const ordered = contact('ordered', '2026-12-05', '2026-12-15');
    expect(contactState([ordered], '2026-12-05', TODAY)).toMatchObject({ hidden: true, orderedSince: false });
  });

  it('an invoice extracted after the call keeps the promise even when dated before it', () => {
    // at the call (1 Dec) the last known order was 15 Oct; an invoice dated 30 Nov was read in later
    const promise = contact('will_order', '2026-12-01', '2026-12-06', { lastOrderAtLog: '2026-10-15' });
    expect(contactState([promise], '2026-11-30', TODAY).promisedOn).toBeNull();
    // nothing new since the call: the promise stands
    expect(contactState([promise], '2026-10-15', TODAY).promisedOn).toBe('2026-12-01');
    // without the snapshot (older rows) only the date counts
    expect(contactState([contact('will_order', '2026-12-01', '2026-12-06')], '2026-11-30', TODAY).promisedOn).toBe('2026-12-01');
    expect(orderedAfterPromise({ day: '2026-12-01', lastOrderAtLog: null }, '2026-11-30')).toBe(false);
    expect(orderedAfterPromise({ day: '2026-12-01' }, null)).toBe(false);
  });
});

describe('suggested order', () => {
  it('usually orders: bought on >= 2 of the last 6 order days, median quantity, most times first, max 6', () => {
    const orderDays = days(8, 30, 5);
    const lines: ProductDayLine[] = [];
    orderDays.forEach((day, i) => {
      lines.push(line(day, 'EVERY TIME', 'F1', [2, 4, 6, 8, 10, 12, 14, 16][i], 10, 1));
      if (i < 4) lines.push(line(day, 'ONLY EARLY', 'F2', 1, 10, 2)); // last 6 = days 2..7: twice (2, 3)
      if (i === 7) lines.push(line(day, 'ONCE', 'F3', 1, 10, 3));
      if (i === 6 || i === 7) lines.push(line(day, 'RETURNED', 'F4', i === 6 ? 3 : -3, 0, 4));
    });
    for (let p = 0; p < 6; p += 1) lines.push(line(orderDays[6], `EXTRA ${p}`, 'F5', 1, 1, 10 + p), line(orderDays[7], `EXTRA ${p}`, 'F5', 1, 1, 10 + p));
    const usual = usualProducts(lines, orderDays);
    expect(usual).toHaveLength(6);
    expect(usual[0]).toEqual({
      productId: 1,
      name: 'EVERY TIME',
      family: 'F1',
      times: 6,
      outOf: 6,
      typicalQuantity: 9,
      lastBought: orderDays[7],
      needsReview: false,
    });
    expect(usual.map((u) => u.name)).not.toContain('ONCE');
    expect(usual.map((u) => u.name)).not.toContain('RETURNED'); // bought once, returned once
    const only = usualProducts(lines.filter((l) => l.product !== 'EVERY TIME' && !l.product.startsWith('EXTRA')), orderDays);
    expect(only.map((u) => [u.name, u.times])).toEqual([['ONLY EARLY', 2]]);
  });

  it('usually orders with fewer than 4 order days: bought on at least half of them', () => {
    const orderDays = days(3, 30, 5);
    const lines = [
      line(orderDays[0], 'TWICE', 'F1', 2, 10),
      line(orderDays[2], 'TWICE', 'F1', 4, 10),
      line(orderDays[1], 'ONCE', 'F2', 1, 10),
    ];
    expect(usualProducts(lines, orderDays).map((u) => [u.name, u.times, u.outOf, u.typicalQuantity, u.productId])).toEqual([['TWICE', 2, 3, 3, null]]);
    expect(usualProducts(lines, [])).toEqual([]);
  });

  function familyMap(entries: Record<string, string[]>) {
    const lines = new Map<string, ProductDayLine[]>();
    for (const [key, families] of Object.entries(entries)) {
      lines.set(key, families.map((family, i) => line('2026-11-01', `${family} P`, family, 1, 100 - i)));
    }
    return familyRevenueByCustomer(lines);
  }

  it('try: families >= 30 % of similar customers buy, only from 3 similar customers on, max 2', () => {
    const families = familyMap({
      me: ['A', 'B', 'C', 'D', 'E'],
      s1: ['A', 'B', 'X', 'Y'],
      s2: ['B', 'C', 'X'],
      s3: ['A', 'D', 'Z', 'E'],
      other: ['A', 'Q', 'X'], // shares only A: not similar
    });
    expect(tryFamilies('me', families)).toEqual([
      { family: 'X', share: 2 / 3, buyers: 2, similarCustomers: 3 },
      { family: 'Y', share: 1 / 3, buyers: 1, similarCustomers: 3 },
    ]);
    const two = familyMap({ me: ['A', 'B'], s1: ['A', 'B', 'X'], s2: ['A', 'B', 'X'] });
    expect(tryFamilies('me', two)).toEqual([]);
    expect(tryFamilies('me', familyMap({ me: ['A'], s1: ['A', 'X'] }))).toEqual([]);
    expect(tryFamilies('nobody', families)).toEqual([]);
  });

  it('unchecked product names: marked in "Usually orders", left out of "Stopped" and "Try"', () => {
    const orderDays = days(12, 30, 5);
    const checked = orderDays.slice(0, 8).map((day) => line(day, 'TEST COLOR 7/1 100ML', 'TEST COLOR', 6, 100, 2));
    // the same product read under a new spelling: new product id, a guessed family, not checked yet
    const guessed = orderDays.slice(8).map((day) => ({ ...line(day, 'TEST COLOUR 7.1', 'TEST COLOUR', 6, 100, 99), needsReview: true }));
    const shampoo = orderDays.map((day) => line(day, 'GLOSS SHAMPOO 1L', 'GLOSS SHAMPOO', 2, 50, 1));
    const lines = [...checked, ...guessed, ...shampoo];
    // without the review flag TEST COLOR would look stopped; with unchecked lines after it, it is not called stopped
    expect(stoppedFamilies(lines.map((l) => ({ ...l, needsReview: false })), orderDays, 30, TODAY).map((s) => s.family)).toEqual(['TEST COLOR']);
    expect(stoppedFamilies(lines, orderDays, 30, TODAY)).toEqual([]);
    // the guessed family itself never shows as stopped either
    expect(stoppedFamilies(guessed, orderDays, 30, TODAY)).toEqual([]);
    const usual = usualProducts(lines, orderDays);
    expect(usual.find((u) => u.productId === 99)).toMatchObject({ needsReview: true, name: 'TEST COLOUR 7.1' });
    expect(usual.find((u) => u.productId === 1)?.needsReview).toBe(false);
    // "Try" never suggests a guessed family
    const byCustomer = new Map<string, ProductDayLine[]>([['k', [...shampoo, ...guessed]]]);
    expect([...familyRevenueByCustomer(byCustomer).get('k')!.keys()]).toEqual(['GLOSS SHAMPOO']);
  });

  it('a family only returned (never bought) does not count as bought', () => {
    const lines = new Map([['k', [line('2026-11-01', 'P', 'A', -1, -10), line('2026-11-01', 'Q', 'B', 2, 10)]]]);
    expect([...familyRevenueByCustomer(lines).get('k')!.keys()]).toEqual(['B']);
  });
});

describe('buildTodayTasks', () => {
  function customer(key: string, name: string, orderDays: string[], revenue12m: number): TodayCustomerInput {
    return { ...customerReorder(orderDays, TODAY)!, key, name, code: key, href: `/customers/${key}`, revenue12m };
  }

  it('lists customers with a reason, hides the ones a contact hides, ranks by score then name', () => {
    const due = days(6, 30, 50); // due
    const active = days(6, 30, 5); // active, nothing wrong
    const customers = [
      customer('K1', 'Beta Salon', due, 1200),
      customer('K2', 'Alpha Salon', due, 1200),
      customer('K3', 'Quiet Salon', active, 1200),
      customer('K4', 'Unpaid Salon', active, 1200),
      customer('K5', 'Call Salon', active, 1200),
      customer('K6', 'Snoozed Salon', due, 2400),
      customer('K7', 'Lost Salon', days(3, 30, 500), 0),
    ];
    const crm = new Map<string, CustomerCrm>([
      ['K4', { phone: '+31 6 0000 0000', overdueAmount: 100, overdueInvoices: 1, reminders: 1, needsCall: false }],
      ['K5', { phone: null, overdueAmount: 400, overdueInvoices: 1, reminders: 3, needsCall: true }],
      ['K2', { phone: '+31 6 1111 1111', overdueAmount: 0, overdueInvoices: 0, reminders: 0, needsCall: false }],
    ]);
    const contacts = new Map([
      ['K6', [contact('snoozed', '2026-12-01', '2026-12-20', { customerKey: 'K6' })]],
      ['K1', [contact('no_answer', '2026-12-04', '2026-12-06', { customerKey: 'K1' }), contact('no_answer', '2026-12-02', '2026-12-04', { customerKey: 'K1' })]],
    ]);
    const { tasks, hidden } = buildTodayTasks({ today: TODAY, customers, orders: new Map(), lines: new Map(), crm, contacts });

    expect(tasks.map((t) => t.key)).toEqual(['K2', 'K1', 'K5']);
    expect(tasks[0]).toMatchObject({ name: 'Alpha Salon', phone: '+31 6 1111 1111', status: 'due', hidden: false, hideUntil: null, lastContact: null });
    expect(tasks[0].score).toBe(tasks[1].score); // tie: name decides
    expect(tasks[0].reasons.map((r) => r.kind)).toEqual(['reorder']);
    expect(tasks[0].score).toBe(tasks[0].monthlyValue);
    expect(tasks[1].lastContact).toMatchObject({ outcome: 'no_answer', noAnswerStreak: 2, day: '2026-12-04' });
    expect(tasks[2]).toMatchObject({ key: 'K5', score: 100, overdueAmount: 400 });
    expect(hidden.map((t) => [t.key, t.hidden, t.hideUntil])).toEqual([['K6', true, '2026-12-20']]);
  });

  it('a promise that was not kept adds a reason', () => {
    const active = days(6, 30, 5);
    const c = customer('K1', 'Promise Salon', active, 1200);
    const contacts = new Map([['K1', [contact('will_order', '2026-12-01', '2026-12-06', { customerKey: 'K1' })]]]);
    // the active customer's last order (2 Dec) is after the promise day: no promise
    expect(buildTodayTasks({ today: TODAY, customers: [c], orders: new Map(), lines: new Map(), crm: new Map(), contacts }).tasks).toEqual([]);
    const before = customer('K1', 'Promise Salon', days(6, 30, 8), 1200); // last order 29 Nov
    const { tasks } = buildTodayTasks({ today: TODAY, customers: [before], orders: new Map(), lines: new Map(), crm: new Map(), contacts });
    expect(tasks[0].reasons).toEqual([{ kind: 'promised', value: tasks[0].score, promisedOn: '2026-12-01' }]);
    expect(tasks[0].score).toBe(Math.round(tasks[0].monthlyValue * 0.9 * 100) / 100);
  });

  it('without suggestions (nav badge, call snapshot) the ranking is the same and the suggested order is empty', () => {
    const due = days(6, 30, 50);
    const lines = new Map([['K1', due.map((day) => line(day, 'P', 'F', 1, 10, 1))]]);
    const input = { today: TODAY, customers: [customer('K1', 'One', due, 1200)], orders: new Map(), lines, crm: new Map(), contacts: new Map() };
    const full = buildTodayTasks(input).tasks;
    const light = buildTodayTasks({ ...input, withSuggestions: false }).tasks;
    expect(full[0].suggested.usual).toHaveLength(1);
    expect(light[0].suggested).toEqual({ usual: [], stopped: [], tryFamilies: [] });
    expect(light.map((t) => [t.key, t.score])).toEqual(full.map((t) => [t.key, t.score]));
  });

  it('sortTasks keeps equal score and name in key order', () => {
    const rows = [
      { key: 'b', name: 'Same', score: 5 },
      { key: 'a', name: 'Same', score: 5 },
      { key: 'c', name: 'Other', score: 9 },
    ];
    expect(sortTasks(rows).map((r) => r.key)).toEqual(['c', 'a', 'b']);
  });
});

describe('wording', () => {
  it('reason lines in plain English', () => {
    const unpaid = { kind: 'unpaid', value: 1, overdueOtherInvoices: 0, otherCurrencies: [] } as const;
    const reasons: TodayReason[] = [
      { kind: 'reorder', value: 1, status: 'due', daysSinceLast: 42, usualGapDays: 30, daysPastUsual: 12, chance: 1, orders: 5 },
      { kind: 'reorder', value: 1, status: 'lapsed', daysSinceLast: 140, usualGapDays: 30, daysPastUsual: 110, chance: 0.5, orders: 5 },
      { kind: 'stopped_family', value: 1, family: 'MOOD COLOR CREAM', lastBought: '2026-10-03', yearRevenue: 100 },
      { kind: 'stopped_family', value: 1, family: 'TEST COLOR', lastBought: '2025-10-03', yearRevenue: 100 },
      { kind: 'shrinking', value: 1, recentMean: 180, usualMedian: 420.4 },
      { ...unpaid, overdueAmount: 640, overdueInvoices: 2, otherCurrencies: [], reminders: 3, needsCall: true },
      { ...unpaid, overdueAmount: 2140.5, overdueInvoices: 1, otherCurrencies: [], reminders: 1, needsCall: false },
      { ...unpaid, overdueAmount: 80, overdueInvoices: 1, otherCurrencies: [], reminders: 0, needsCall: false },
      { kind: 'promised', value: 1, promisedOn: '2026-12-01' },
    ];
    expect(reasons.map((r) => reasonText(r, TODAY))).toEqual([
      '12 days past their usual reorder time',
      'No order for 140 days (usually every 30)',
      'Stopped buying MOOD COLOR CREAM (last on 3 Oct)',
      'Stopped buying TEST COLOR (last on 3 Oct 2025)',
      'Orders are getting smaller: last two EUR 180 vs usual EUR 420',
      'EUR 640 overdue, 3 reminders sent',
      'EUR 2.141 overdue, 1 reminder sent',
      'EUR 80 overdue',
      'On 1 Dec they said they would order; no order since',
    ]);
    expect(
      reasonText({ kind: 'reorder', value: 1, status: 'due', daysSinceLast: 31, usualGapDays: 30, daysPastUsual: 1, chance: 1, orders: 3 }, TODAY),
    ).toBe('1 day past their usual reorder time');
  });

  it('never "EUR 0 overdue": other currencies are counted, a needs-a-call invoice without EUR debt says so', () => {
    const base = { kind: 'unpaid', value: 0, overdueAmount: 0, overdueInvoices: 0, overdueOtherInvoices: 0, otherCurrencies: [] as string[] } as const;
    // only a GBP invoice, pending with 3 reminders (needs a call)
    expect(reasonText({ ...base, overdueInvoices: 1, overdueOtherInvoices: 1, otherCurrencies: ['GBP'], reminders: 3, needsCall: true }, TODAY)).toBe(
      '1 invoice overdue in GBP, 3 reminders sent',
    );
    // a needs-a-call invoice that is not past its due date
    expect(reasonText({ ...base, reminders: 3, needsCall: true }, TODAY)).toBe('Invoice still unpaid, 3 reminders sent');
    // EUR and USD together: the EUR amount, the USD count, never added up
    expect(
      reasonText({ ...base, overdueAmount: 640, overdueInvoices: 3, overdueOtherInvoices: 2, otherCurrencies: ['USD'], reminders: 1, needsCall: false }, TODAY),
    ).toBe('EUR 640 overdue, 2 invoices overdue in USD, 1 reminder sent');
    const crm: CustomerCrm = { phone: null, overdueAmount: 0, overdueInvoices: 1, overdueOtherInvoices: 1, otherCurrencies: ['GBP'], reminders: 3, needsCall: true };
    expect(unpaidReason(crm)).toMatchObject({ value: 0, overdueOtherInvoices: 1, otherCurrencies: ['GBP'] });
  });

  it('no made-up habit with fewer than 3 orders', () => {
    const lapsed = { kind: 'reorder', value: 1, status: 'lapsed', daysSinceLast: 100, usualGapDays: 45, daysPastUsual: 55, chance: 0.9 } as const;
    expect(reasonText({ ...lapsed, orders: 1 }, TODAY)).toBe('Ordered once, 100 days ago');
    expect(reasonText({ ...lapsed, orders: 2 }, TODAY)).toBe('Only 2 orders so far, the last 100 days ago');
    expect(reasonText({ ...lapsed, orders: 3 }, TODAY)).toBe('No order for 100 days (usually every 45)');
    const once = customerReorder(days(1, 30, 100), TODAY)!;
    expect(reorderReason(once, 100)).toMatchObject({ orders: 1, usualGapDays: 45 });
  });

  it('last contact, days ago, summary and whole euros', () => {
    expect(daysAgoText(TODAY, TODAY)).toBe('today');
    expect(daysAgoText('2026-12-06', TODAY)).toBe('yesterday');
    expect(daysAgoText('2026-12-05', TODAY)).toBe('2 days ago');
    expect(lastContactText({ outcome: 'no_answer', day: '2026-12-05', noAnswerStreak: 2 }, TODAY)).toBe('No answer 2 days ago, tried 2 times');
    expect(lastContactText({ outcome: 'no_answer', day: '2026-12-05', noAnswerStreak: 1 }, TODAY)).toBe('No answer 2 days ago');
    expect(lastContactText({ outcome: 'called', day: '2026-12-06', noAnswerStreak: 0 }, TODAY)).toBe('Talked yesterday');
    // "at risk", not "a month at risk": the score includes a quarter of the overdue money, a one-off amount
    expect(todaySummary(8, 2140.4)).toBe('8 salons to call, EUR 2.140 at risk');
    expect(todaySummary(1, 99.5)).toBe('1 salon to call, EUR 100 at risk');
    expect(todaySummary(0, 0)).toBe('Nobody to call today.');
    // the empty list never claims that nothing is overdue, and says when salons are only off the list
    expect(todayEmptyText(0)).toBe(TODAY_EMPTY_TEXT);
    expect(TODAY_EMPTY_TEXT).not.toMatch(/overdue/);
    expect(todayEmptyText(15)).toBe('15 salons are off the list for now: a call was logged or they were snoozed.');
    expect(todayEmptyText(1)).toBe('1 salon is off the list for now: a call was logged or they were snoozed.');
    expect(wholeEuros(12.34)).toBe('EUR 12');
    expect(wholeEuros(Number.NaN)).toBe('EUR 0');
  });
});

describe('parseContactInput', () => {
  it('accepts every outcome and cleans the note', () => {
    for (const outcome of CONTACT_OUTCOMES) {
      const snoozeUntil = outcome === 'snoozed' ? '2026-12-14' : 'ignored';
      const parsed = parseContactInput({ customerKey: ' DEV9001 ', outcome, note: '  Call back\r\nafter 10  ', snoozeUntil }, TODAY);
      expect(parsed).toEqual({
        ok: true,
        value: { customerKey: 'DEV9001', outcome, note: 'Call back\nafter 10', snoozeUntil: outcome === 'snoozed' ? '2026-12-14' : null },
      });
    }
    expect(parseContactInput({ customerKey: 'k', outcome: 'called', note: '   ' }, TODAY)).toMatchObject({ ok: true, value: { note: null } });
    expect(parseContactInput({ customerKey: 'k', outcome: 'called' }, TODAY)).toMatchObject({ ok: true, value: { note: null } });
  });

  it('refuses a bad outcome, key, note or snooze day', () => {
    const bad = (raw: Parameters<typeof parseContactInput>[0]) => parseContactInput(raw, TODAY);
    expect(bad({ customerKey: 'k', outcome: 'maybe' })).toEqual({ ok: false, error: 'Pick what happened on the call.' });
    expect(bad({ customerKey: 'k', outcome: 'CALLED' }).ok).toBe(false);
    expect(bad({ customerKey: '', outcome: 'called' }).ok).toBe(false);
    expect(bad({ customerKey: 'x'.repeat(301), outcome: 'called' }).ok).toBe(false);
    expect(bad({ customerKey: 'a\u0000b', outcome: 'called' }).ok).toBe(false);
    expect(bad({ customerKey: 'k', outcome: 'called', note: 'x'.repeat(501) })).toEqual({
      ok: false,
      error: 'Keep the note under 500 characters.',
    });
    expect(bad({ customerKey: 'k', outcome: 'called', note: 'x'.repeat(500) }).ok).toBe(true);
    expect(bad({ customerKey: 'k', outcome: 'called', note: 'bell\u0007' }).ok).toBe(false);
    expect(bad({ customerKey: 'k', outcome: 'called', note: 42 }).ok).toBe(false);
    expect(bad({ customerKey: 'k', outcome: 'snoozed' }).ok).toBe(false);
    expect(bad({ customerKey: 'k', outcome: 'snoozed', snoozeUntil: TODAY }).ok).toBe(false);
    expect(bad({ customerKey: 'k', outcome: 'snoozed', snoozeUntil: '2027-03-08' }).ok).toBe(false);
    expect(bad({ customerKey: 'k', outcome: 'snoozed', snoozeUntil: '2027-03-07' }).ok).toBe(true);
  });
});

describe('usualQuantity', () => {
  it('keeps the suggested quantity whole when every order was whole', async () => {
    const { usualQuantity } = await import('@/lib/today-logic');
    expect(usualQuantity([2, 3])).toBe(3);
    expect(usualQuantity([2, 2, 3, 3])).toBe(3);
    expect(usualQuantity([1.5, 2])).toBe(1.75);
    expect(usualQuantity([])).toBeNull();
  });
});
