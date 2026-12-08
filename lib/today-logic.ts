// The "Today" list rules: which salons to call, why, how much money is at risk, what to suggest on the
// call, and how long a logged call keeps a salon off the list. Pure (no DB), so it is unit-tested in
// tests/today-logic.test.ts and safe to import from server and client components.
//
// Money is EUR excl. VAT for sales (lib/sales.ts), except the overdue amount of CRM invoices, which is the
// invoice total as stored (incl. VAT). Dates are calendar days 'YYYY-MM-DD'; "today" is always passed in.
// lib/today.ts loads the rows and calls buildTodayTasks(); every factor lives in TODAY_RULES.

import { money, shortDate } from './format';
import {
  addDays,
  addMonths,
  cents,
  daysBetween,
  distinctDays,
  isIsoDay,
  medianGapDays,
  REORDER_RULES,
  stoppedBuyingFamily,
  type CustomerReorder,
  type ReorderStatus,
} from './sales-logic';

// ---------------------------------------------------------------------------------------------
// Rules (every factor lives here)
// ---------------------------------------------------------------------------------------------

export const TODAY_RULES = {
  /** Days a logged outcome keeps the customer off the list (snoozed: the chosen day instead). */
  hideDays: { ordered: 10, will_order: 5, called: 7, messaged: 4, no_answer: 2, not_interested: 45 },
  /** A snooze date must be snoozeMinDays..snoozeMaxDays after today; the form suggests snoozeDefaultDays. */
  snoozeMinDays: 1,
  snoozeMaxDays: 90,
  snoozeDefaultDays: 7,
  /** From this many "no answer" in a row (the new one included) the customer is hidden noAnswerLongHideDays. */
  noAnswerEscalateAfter: 3,
  noAnswerLongHideDays: 7,
  /** Longest note on a contact (the database CHECK says the same). */
  noteMaxLength: 500,
  /** A contact can be undone by the same user for this many minutes. */
  undoMinutes: 15,
  /** Contacts read per customer for the hide rule and the "no answer" streak. */
  contactsPerCustomer: 10,

  /** monthlyValue = revenue of the last 12 months / clamp(months since the first order, 1, 12). */
  maxMonths: 12,
  daysPerMonth: 365.25 / 12,
  /**
   * Chance the customer still orders, by r = days since the last order / usual gap: 1.0 up to r = 2 (due),
   * then down in a straight line to chanceFloor at r = chanceFloorRatio, never lower.
   */
  chanceFullRatio: 2,
  chanceFloorRatio: 8,
  chanceFloor: 0.2,

  /** stopped_family: revenue of the family in the 12 months before it was last bought / 12 x this. */
  stoppedFamilyFactor: 0.8,
  maxStoppedFamilies: 3,

  /** shrinking: from this many order days on, the mean of the last recentOrders order amounts ... */
  shrinkMinOrderDays: 4,
  shrinkRecentOrders: 2,
  /** ... below this share of the median of the orders before them ... */
  shrinkRatio: 0.6,
  /** ... is worth (median - recent mean) x (30 / usual gap) x shrinkFactor a month. */
  shrinkFactor: 0.6,

  /**
   * new_salon (the second order is the biggest retention lever): exactly one order day, newSalonFromDays..
   * newSalonUntilDays days ago, and no reorder reason yet. Worth the first order amount x newSalonFactor
   * (a one-off amount, like unpaid).
   */
  newSalonFromDays: 14,
  newSalonUntilDays: 60,
  newSalonFactor: 0.6,

  /**
   * running_low (product level, earlier than "stopped buying"): a product bought on >= runningLowMinDays
   * order days has its own usual gap (median gap between those days, clamped runningLowMinGapDays..
   * runningLowMaxGapDays). It is running low when it was last bought more than runningLowRatio x that gap
   * ago while the customer ordered something else since. Worth the product's revenue in the 12 months
   * before it was last bought / 12 x runningLowFactor a month; at most maxRunningLow per customer.
   * Not after runningLowMaxRatio x its gap: by then they switched (another shade) or stopped, and the
   * stopped_family rule covers a family they gave up (v2 addition, not in the spec: on the dev seed most
   * "running low" products were last bought 3 to 10 gaps ago).
   */
  runningLowMinDays: 3,
  runningLowMinGapDays: 14,
  runningLowMaxGapDays: 180,
  runningLowRatio: 1.4,
  runningLowMaxRatio: 3,
  runningLowFactor: 0.7,
  maxRunningLow: 3,

  /** unpaid: this share of the overdue amount (money to collect, counted once, not monthly). */
  unpaidFactor: 0.25,
  /** promised: monthlyValue x this. */
  promisedFactor: 0.9,

  /** Suggested order, "Usually orders": bought on >= usualMinTimes of the last usualRecentOrders order days ... */
  usualRecentOrders: 6,
  usualMinTimes: 2,
  /** ... or, with fewer than usualFewOrders order days, on >= usualFewShare of all of them. */
  usualFewOrders: 4,
  usualFewShare: 0.5,
  maxUsualProducts: 6,
  /** "Try": families of similar customers (sharing >= similarMinShared of this customer's top similarTopFamilies). */
  similarTopFamilies: 4,
  similarMinShared: 2,
  minSimilarCustomers: 3,
  tryMinShare: 0.3,
  maxTryFamilies: 2,

  /** Stats: contacts of the last statsDays days; an order within orderedWithinDays after the call counts. */
  statsDays: 30,
  /** The stats windows the page can switch between (?stats=90). */
  statsDaysOptions: [30, 90],
  orderedWithinDays: 14,
  /** The page shows this many tasks before "Show all". */
  listLimit: 20,
} as const;

// ---------------------------------------------------------------------------------------------
// Outcomes and contacts
// ---------------------------------------------------------------------------------------------

/**
 * Every outcome a contact can have. 'messaged' (an e-mail or WhatsApp was sent) needs migration 005: on a
 * database with only 004 the CHECK constraint refuses it (see MESSAGED_MISSING_TEXT).
 */
export const CONTACT_OUTCOMES = ['ordered', 'will_order', 'called', 'messaged', 'no_answer', 'not_interested', 'snoozed'] as const;
export type ContactOutcome = (typeof CONTACT_OUTCOMES)[number];

/** Button and log labels ("called" is shown as "Talked"). */
export const CONTACT_OUTCOME_LABELS: Record<ContactOutcome, string> = {
  ordered: 'Ordered',
  will_order: 'Will order',
  called: 'Talked',
  messaged: 'Sent a message',
  no_answer: 'No answer',
  not_interested: 'Not interested',
  snoozed: 'Snoozed',
};

export function isContactOutcome(value: unknown): value is ContactOutcome {
  return typeof value === 'string' && (CONTACT_OUTCOMES as readonly string[]).includes(value);
}

/** One logged contact (a customer_contacts row). */
export type ContactRecord = {
  id: number;
  customerKey: string;
  customerName: string | null;
  outcome: ContactOutcome;
  note: string | null;
  /** The customer stays off the list while today < hideUntil. */
  hideUntil: string;
  /** Calendar day it was logged (Europe/Amsterdam). */
  day: string;
  /** ISO timestamp it was logged. */
  createdAt: string;
  createdBy: string | null;
  /** Reason kinds of the task when it was logged. */
  reasons: string[];
  valueAtRisk: number | null;
  /**
   * The customer's last counted invoice day when the call was logged (null/undefined: not known). With it, an
   * invoice extracted after the call, even one dated a bit earlier, still keeps a "will order" promise.
   */
  lastOrderAtLog?: string | null;
};

/** "No answer" contacts in a row, counted from the newest contact back. `contacts` newest first. */
export function noAnswerStreak(contacts: ReadonlyArray<Pick<ContactRecord, 'outcome'>>): number {
  let streak = 0;
  for (const contact of contacts) {
    if (contact.outcome !== 'no_answer') break;
    streak += 1;
  }
  return streak;
}

/**
 * The day a new contact keeps the customer off the list until. `previousNoAnswerStreak` = noAnswerStreak()
 * of the contacts logged before this one; a "no answer" that makes it noAnswerEscalateAfter or more in a
 * row hides noAnswerLongHideDays. Snoozed needs a valid snoozeUntil (see snoozeError).
 */
export function hideUntilFor(
  outcome: ContactOutcome,
  today: string,
  options: { snoozeUntil?: string | null; previousNoAnswerStreak?: number } = {},
): string {
  if (outcome === 'snoozed') {
    const until = options.snoozeUntil ?? null;
    const error = snoozeError(until, today);
    if (error) throw new Error(error);
    return until as string;
  }
  if (outcome === 'no_answer' && (options.previousNoAnswerStreak ?? 0) + 1 >= TODAY_RULES.noAnswerEscalateAfter) {
    return addDays(today, TODAY_RULES.noAnswerLongHideDays);
  }
  return addDays(today, TODAY_RULES.hideDays[outcome]);
}

/** First, default and last day a snooze may be set to. */
export function snoozeRange(today: string): { min: string; defaultDay: string; max: string } {
  return {
    min: addDays(today, TODAY_RULES.snoozeMinDays),
    defaultDay: addDays(today, TODAY_RULES.snoozeDefaultDays),
    max: addDays(today, TODAY_RULES.snoozeMaxDays),
  };
}

/** Error text for a snooze day, or null when it is a real day 1..90 days after today. */
export function snoozeError(value: unknown, today: string): string | null {
  if (!isIsoDay(value)) return 'Pick the day to call again.';
  const days = daysBetween(today, value);
  if (days < TODAY_RULES.snoozeMinDays || days > TODAY_RULES.snoozeMaxDays) {
    return `Pick a day between tomorrow and ${TODAY_RULES.snoozeMaxDays} days from now.`;
  }
  return null;
}

export type ContactInput = {
  customerKey: string;
  outcome: ContactOutcome;
  note: string | null;
  /** Set only for 'snoozed'. */
  snoozeUntil: string | null;
};

const MAX_KEY_LENGTH = 300;
const KEY_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// Notes may hold line breaks and tabs, no other control characters.
const NOTE_CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f]/;

/**
 * Checks what the outcome buttons send (server actions call this before logContact). Trims the key and the
 * note; an empty note is null; CRLF becomes LF. Error texts are written for the operator.
 */
export function parseContactInput(
  raw: { customerKey?: unknown; outcome?: unknown; note?: unknown; snoozeUntil?: unknown },
  today: string,
): { ok: true; value: ContactInput } | { ok: false; error: string } {
  const customerKey = typeof raw.customerKey === 'string' ? raw.customerKey.trim() : '';
  if (!customerKey || customerKey.length > MAX_KEY_LENGTH || KEY_CONTROL_CHARS.test(customerKey)) {
    return { ok: false, error: 'Unknown customer. Refresh the page.' };
  }
  if (!isContactOutcome(raw.outcome)) return { ok: false, error: 'Pick what happened on the call.' };
  if (raw.note !== undefined && raw.note !== null && typeof raw.note !== 'string') {
    return { ok: false, error: 'The note must be text.' };
  }
  const note = typeof raw.note === 'string' ? raw.note.replace(/\r\n?/g, '\n').trim() : '';
  if (note.length > TODAY_RULES.noteMaxLength) {
    return { ok: false, error: `Keep the note under ${TODAY_RULES.noteMaxLength} characters.` };
  }
  if (NOTE_CONTROL_CHARS.test(note)) return { ok: false, error: 'The note has characters that cannot be saved.' };
  let snoozeUntil: string | null = null;
  if (raw.outcome === 'snoozed') {
    const value = typeof raw.snoozeUntil === 'string' ? raw.snoozeUntil.trim() : raw.snoozeUntil;
    const error = snoozeError(value, today);
    if (error) return { ok: false, error };
    snoozeUntil = value as string;
  }
  return { ok: true, value: { customerKey, outcome: raw.outcome, note: note || null, snoozeUntil } };
}

export type ContactState = {
  /** Newest contact, or null. */
  latest: ContactRecord | null;
  noAnswerStreak: number;
  /** A counted invoice is dated after the day of the latest contact (clears the hide). */
  orderedSince: boolean;
  /** Off the list today (today < latest.hideUntil and no order since). */
  hidden: boolean;
  /** Day of the latest contact when it was "will order", its hide day passed and no order came since. */
  promisedOn: string | null;
};

/**
 * True when the customer kept a "will order" promise: an invoice dated on or after the day of the call, or
 * an invoice that was not there yet when the call was logged (extracted later, possibly dated a bit earlier).
 */
export function orderedAfterPromise(contact: Pick<ContactRecord, 'day' | 'lastOrderAtLog'>, lastOrderDay: string | null): boolean {
  if (!lastOrderDay) return false;
  if (lastOrderDay >= contact.day) return true;
  return Boolean(contact.lastOrderAtLog) && lastOrderDay > (contact.lastOrderAtLog as string);
}

/**
 * How the logged contacts affect a customer today. `contacts` newest first; `lastOrderDay` is the
 * customer's last counted invoice day.
 * - Hide: an invoice dated AFTER the latest contact's day clears it. Not one of the same day: after
 *   "Ordered" that very day's order would otherwise bring the salon straight back.
 * - Promise: a "will order" whose hide day passed is kept by any order on or after the call day, or one
 *   that arrived after the call was logged (orderedAfterPromise).
 */
export function contactState(contacts: readonly ContactRecord[], lastOrderDay: string | null, today: string): ContactState {
  const latest = contacts[0] ?? null;
  if (!latest) return { latest, noAnswerStreak: 0, orderedSince: false, hidden: false, promisedOn: null };
  const orderedSince = Boolean(lastOrderDay && lastOrderDay > latest.day);
  const waiting = today < latest.hideUntil;
  const promiseKept = orderedAfterPromise(latest, lastOrderDay);
  return {
    latest,
    noAnswerStreak: noAnswerStreak(contacts),
    orderedSince,
    hidden: waiting && !orderedSince,
    promisedOn: latest.outcome === 'will_order' && !waiting && !promiseKept ? latest.day : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Value at risk
// ---------------------------------------------------------------------------------------------

/** Chance the customer still orders at r = days since the last order / usual gap (see TODAY_RULES). */
export function reorderChance(ratio: number): number {
  const r = TODAY_RULES;
  if (!Number.isFinite(ratio) || ratio <= r.chanceFullRatio) return 1;
  const slope = (1 - r.chanceFloor) / (r.chanceFloorRatio - r.chanceFullRatio);
  return Math.max(r.chanceFloor, 1 - slope * (ratio - r.chanceFullRatio));
}

/** Months the customer has been buying, for monthlyValue: clamp(days since the first order / 30.44, 1, 12). */
export function monthsActive(firstOrder: string, today: string): number {
  const months = Math.max(0, daysBetween(firstOrder, today)) / TODAY_RULES.daysPerMonth;
  return Math.min(TODAY_RULES.maxMonths, Math.max(1, months));
}

/** Revenue a month: revenue of the last 12 months / monthsActive. Rounded to cents. */
export function monthlyValue(revenue12m: number, firstOrder: string, today: string): number {
  return cents(Math.max(0, revenue12m) / monthsActive(firstOrder, today));
}

export function median(values: readonly number[]): number | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The usual quantity to suggest: the median, kept whole when every quantity was whole (2 and 3 -> 3). */
export function usualQuantity(values: readonly number[]): number | null {
  const m = median(values);
  if (m === null) return null;
  return values.every((v) => !Number.isFinite(v) || Number.isInteger(v)) ? Math.round(m) : m;
}

// ---------------------------------------------------------------------------------------------
// Reasons
// ---------------------------------------------------------------------------------------------

export type ReasonKind = 'reorder' | 'new_salon' | 'running_low' | 'stopped_family' | 'shrinking' | 'unpaid' | 'promised';
export const REASON_KINDS: readonly ReasonKind[] = ['promised', 'reorder', 'new_salon', 'running_low', 'stopped_family', 'shrinking', 'unpaid'];

/** Short labels of the reason kinds (stats table, card badge). 'none': a call logged without a task snapshot. */
export const REASON_LABELS: Record<ReasonKind | 'none', string> = {
  promised: 'Said they would order',
  reorder: 'Reorder time',
  new_salon: 'New salon',
  running_low: 'Running low',
  stopped_family: 'Stopped buying',
  shrinking: 'Smaller orders',
  unpaid: 'Unpaid',
  none: 'No reason saved',
};

export type ReorderReason = {
  kind: 'reorder';
  /** EUR a month at risk. */
  value: number;
  status: 'due' | 'lapsed';
  daysSinceLast: number;
  usualGapDays: number;
  /** daysSinceLast - usualGapDays. */
  daysPastUsual: number;
  chance: number;
  /** Distinct order days; below REORDER_RULES.minOrdersForMedian the usual gap is a default, not a habit. */
  orders: number;
};
export type StoppedFamilyReason = {
  kind: 'stopped_family';
  value: number;
  family: string;
  lastBought: string;
  /** Family revenue in the 12 months up to lastBought. */
  yearRevenue: number;
};
export type ShrinkingReason = {
  kind: 'shrinking';
  value: number;
  /** Mean amount of the last 2 order days. */
  recentMean: number;
  /** Median amount of the order days before them. */
  usualMedian: number;
};
export type UnpaidReason = {
  kind: 'unpaid';
  value: number;
  /** Sum of the overdue pending CRM invoices (EUR, incl. VAT as stored). */
  overdueAmount: number;
  /** Overdue invoices in every currency. */
  overdueInvoices: number;
  /** Of those, the ones not in EUR (never added to overdueAmount), and their currencies. */
  overdueOtherInvoices: number;
  otherCurrencies: string[];
  /** Most customer reminders sent on one of them. */
  reminders: number;
  /** At least one invoice is in the "needs a call" set (all reminders sent, not handed to the accountant). */
  needsCall: boolean;
};
export type PromisedReason = {
  kind: 'promised';
  value: number;
  /** Day of the "will order" contact. */
  promisedOn: string;
};
export type NewSalonReason = {
  kind: 'new_salon';
  /** EUR (one-off): firstAmount x newSalonFactor. */
  value: number;
  /** The only order day and its amount (excl. VAT). */
  firstOrder: string;
  firstAmount: number;
  daysSinceFirst: number;
};
export type RunningLowReason = {
  kind: 'running_low';
  /** EUR a month at risk. */
  value: number;
  productId: number | null;
  product: string;
  family: string;
  /** The product's own usual gap (days, clamped). */
  usualGapDays: number;
  lastBought: string;
  daysSinceBought: number;
  /** Median positive quantity per order day. */
  typicalQuantity: number | null;
  /** Product revenue in the 12 months up to lastBought. */
  yearRevenue: number;
};
export type TodayReason =
  | ReorderReason
  | NewSalonReason
  | RunningLowReason
  | StoppedFamilyReason
  | ShrinkingReason
  | UnpaidReason
  | PromisedReason;

/** The reorder reason (due or lapsed only; active and lost are not a reorder task). */
export function reorderReason(reorder: CustomerReorder, monthly: number): ReorderReason | null {
  if (reorder.status !== 'due' && reorder.status !== 'lapsed') return null;
  const chance = reorderChance(reorder.daysSinceLast / reorder.usualGapDays);
  return {
    kind: 'reorder',
    value: cents(monthly * chance),
    status: reorder.status,
    daysSinceLast: reorder.daysSinceLast,
    usualGapDays: reorder.usualGapDays,
    daysPastUsual: reorder.daysSinceLast - reorder.usualGapDays,
    chance,
    orders: reorder.orders,
  };
}

/** One customer's order day and its amount (all invoices of that day, excl. VAT). */
export type OrderDay = { day: string; amount: number };

/**
 * The shrinking reason: last 2 orders well below the usual order (customer active or due, >= 4 order days).
 * Only days with a positive amount are orders: a return or credit day says nothing about the order size.
 */
export function shrinkingReason(orders: readonly OrderDay[], status: ReorderStatus, usualGap: number): ShrinkingReason | null {
  const r = TODAY_RULES;
  if (status !== 'active' && status !== 'due') return null;
  const sorted = [...orders]
    .filter((o) => isIsoDay(o.day) && Number.isFinite(o.amount) && o.amount > 0)
    .sort((a, b) => a.day.localeCompare(b.day));
  if (sorted.length < r.shrinkMinOrderDays) return null;
  const recent = sorted.slice(-r.shrinkRecentOrders).map((o) => o.amount);
  const before = sorted.slice(0, -r.shrinkRecentOrders).map((o) => o.amount);
  const usual = median(before);
  if (usual === null || usual <= 0) return null;
  const recentMean = recent.reduce((sum, v) => sum + v, 0) / recent.length;
  if (recentMean >= r.shrinkRatio * usual) return null;
  return {
    kind: 'shrinking',
    value: cents((usual - recentMean) * (30 / usualGap) * r.shrinkFactor),
    recentMean: cents(recentMean),
    usualMedian: cents(usual),
  };
}

/** One product line total of one customer on one order day (lines of that day added up). */
export type ProductDayLine = {
  day: string;
  productId: number | null;
  product: string;
  family: string;
  /** Net quantity that day (returns subtract). */
  quantity: number;
  /** Net revenue that day, EUR excl. VAT. */
  revenue: number;
  /**
   * The product is new to the extractor and not checked yet (products.needs_review): its name and family
   * may be a guess. Left out of "Stopped" and "Try"; marked in "Usually orders".
   */
  needsReview?: boolean;
};

export type StoppedFamily = {
  family: string;
  lastBought: string;
  /** Family revenue in the 12 months up to and including lastBought. */
  yearRevenue: number;
  /** Median positive family quantity per order day. */
  typicalQuantity: number | null;
};

/**
 * The newest day with an unchecked line of positive quantity (products.needs_review, which is also true for a
 * line without a product match), or null. Lines bought before it may have been bought again on it under a
 * new spelling.
 */
function lastUncheckedDay(lines: readonly ProductDayLine[]): string | null {
  let last: string | null = null;
  for (const line of lines) {
    if (line.needsReview && isIsoDay(line.day) && line.quantity > 0 && (!last || line.day > last)) last = line.day;
  }
  return last;
}

/**
 * Families the customer stopped buying (lib/sales-logic stoppedBuyingFamily), most revenue first.
 * Unchecked products (needsReview) are left out, and no family counts as stopped while the customer has
 * unchecked lines after it was last bought: those may be the same product under a new spelling.
 */
export function stoppedFamilies(
  lines: readonly ProductDayLine[],
  customerDays: readonly string[],
  usualGap: number,
  today: string,
): StoppedFamily[] {
  const lastUnchecked = lastUncheckedDay(lines);
  const byFamily = new Map<string, Map<string, { quantity: number; revenue: number }>>();
  for (const line of lines) {
    if (!isIsoDay(line.day) || line.needsReview) continue;
    const days = byFamily.get(line.family) ?? new Map<string, { quantity: number; revenue: number }>();
    const day = days.get(line.day) ?? { quantity: 0, revenue: 0 };
    day.quantity += line.quantity;
    day.revenue += line.revenue;
    days.set(line.day, day);
    byFamily.set(line.family, days);
  }
  const result: StoppedFamily[] = [];
  for (const [family, days] of byFamily) {
    const familyDays = distinctDays([...days].filter(([, d]) => d.quantity > 0).map(([day]) => day));
    if (!familyDays.length) continue;
    if (!stoppedBuyingFamily({ familyDays, customerDays, usualGapDays: usualGap, today })) continue;
    const lastBought = familyDays[familyDays.length - 1];
    if (lastUnchecked && lastUnchecked > lastBought) continue;
    const from = addMonths(lastBought, -12);
    let yearRevenue = 0;
    for (const [day, d] of days) if (day > from && day <= lastBought) yearRevenue += d.revenue;
    result.push({
      family,
      lastBought,
      yearRevenue: cents(yearRevenue),
      typicalQuantity: usualQuantity([...days.values()].filter((d) => d.quantity > 0).map((d) => d.quantity)),
    });
  }
  return result.sort((a, b) => b.yearRevenue - a.yearRevenue || a.family.localeCompare(b.family));
}

/** stopped_family reasons (customer active or due), the most valuable maxStoppedFamilies. */
export function stoppedFamilyReasons(stopped: readonly StoppedFamily[], status: ReorderStatus): StoppedFamilyReason[] {
  if (status !== 'active' && status !== 'due') return [];
  return stopped
    .map((s) => ({
      kind: 'stopped_family' as const,
      value: cents((Math.max(0, s.yearRevenue) / 12) * TODAY_RULES.stoppedFamilyFactor),
      family: s.family,
      lastBought: s.lastBought,
      yearRevenue: s.yearRevenue,
    }))
    .sort((a, b) => b.value - a.value || a.family.localeCompare(b.family))
    .slice(0, TODAY_RULES.maxStoppedFamilies);
}

/** Days with a positive amount (real orders, not return or credit days), oldest first, amounts of a day added up. */
function positiveOrderDays(orders: readonly OrderDay[]): OrderDay[] {
  const byDay = new Map<string, number>();
  for (const o of orders) {
    if (!isIsoDay(o.day) || !Number.isFinite(o.amount)) continue;
    byDay.set(o.day, (byDay.get(o.day) ?? 0) + o.amount);
  }
  return [...byDay]
    .filter(([, amount]) => amount > 0)
    .map(([day, amount]) => ({ day, amount }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

/**
 * new_salon: exactly one order day (positive amount), newSalonFromDays..newSalonUntilDays days ago, and no
 * reorder reason. Once the reorder reason applies (the default gap makes the customer due), reorder replaces
 * it, so the two are never counted together.
 */
export function newSalonReason(orders: readonly OrderDay[], reorder: ReorderReason | null, today: string): NewSalonReason | null {
  const r = TODAY_RULES;
  if (reorder) return null;
  const real = positiveOrderDays(orders);
  if (real.length !== 1) return null;
  const [first] = real;
  const days = daysBetween(first.day, today);
  if (days < r.newSalonFromDays || days > r.newSalonUntilDays) return null;
  return {
    kind: 'new_salon',
    value: cents(first.amount * r.newSalonFactor),
    firstOrder: first.day,
    firstAmount: cents(first.amount),
    daysSinceFirst: days,
  };
}

/** A product's own usual gap: the median gap between its order days, clamped runningLowMinGapDays..MaxGapDays, whole days. */
export function productGapDays(days: readonly string[]): number | null {
  const median = medianGapDays(distinctDays(days));
  if (median === null) return null;
  const r = TODAY_RULES;
  return Math.round(Math.min(r.runningLowMaxGapDays, Math.max(r.runningLowMinGapDays, median)));
}

const productKey = (productId: number | null, name: string) => (productId !== null ? `id:${productId}` : `name:${name}`);

/**
 * running_low reasons (customer active or due): products bought on >= 3 order days whose own usual gap has
 * passed by more than 1.4 times (but not 3 times: then they switched or stopped) while the customer ordered
 * something else since (else it is just the customer being late, which `reorder` covers). Skipped: unchecked
 * products (needsReview), every product last bought before the customer's newest unchecked line (it may have
 * been bought again under a new spelling, as in stoppedFamilies), products of a family that is already a
 * stopped_family reason (no double count), and products worth nothing. Most value first, max 3.
 * `orderDays` = the customer's order days (positive amounts).
 */
export function runningLowReasons(
  lines: readonly ProductDayLine[],
  orderDays: readonly string[],
  status: ReorderStatus,
  stoppedFamilyNames: ReadonlySet<string>,
  today: string,
): RunningLowReason[] {
  const r = TODAY_RULES;
  if (status !== 'active' && status !== 'due') return [];
  const sortedOrders = distinctDays(orderDays);
  const lastOrder = sortedOrders[sortedOrders.length - 1];
  if (!lastOrder) return [];
  const lastUnchecked = lastUncheckedDay(lines);

  type Product = { productId: number | null; name: string; family: string; unchecked: boolean; days: Map<string, { quantity: number; revenue: number }> };
  const products = new Map<string, Product>();
  for (const line of lines) {
    if (!isIsoDay(line.day)) continue;
    const key = productKey(line.productId, line.product);
    const p: Product = products.get(key) ?? { productId: line.productId, name: line.product, family: line.family, unchecked: false, days: new Map() };
    const day = p.days.get(line.day) ?? { quantity: 0, revenue: 0 };
    day.quantity += line.quantity;
    day.revenue += line.revenue;
    p.days.set(line.day, day);
    if (line.needsReview) p.unchecked = true;
    products.set(key, p);
  }

  const result: RunningLowReason[] = [];
  for (const p of products.values()) {
    if (p.unchecked || stoppedFamilyNames.has(p.family)) continue;
    const bought = distinctDays([...p.days].filter(([, d]) => d.quantity > 0).map(([day]) => day));
    if (bought.length < r.runningLowMinDays) continue;
    const gap = productGapDays(bought);
    if (gap === null) continue;
    const lastBought = bought[bought.length - 1];
    const daysSinceBought = daysBetween(lastBought, today);
    if (daysSinceBought <= r.runningLowRatio * gap || daysSinceBought > r.runningLowMaxRatio * gap) continue;
    if (lastOrder <= lastBought) continue; // nothing else ordered since: the customer is just late
    if (lastUnchecked && lastUnchecked > lastBought) continue; // maybe bought again under a new spelling
    const from = addMonths(lastBought, -12);
    let yearRevenue = 0;
    for (const [day, d] of p.days) if (day > from && day <= lastBought) yearRevenue += d.revenue;
    // cents first: the sum must not depend on the order of the rows (float noise)
    yearRevenue = cents(yearRevenue);
    const value = cents((Math.max(0, yearRevenue) / 12) * r.runningLowFactor);
    if (value <= 0) continue;
    result.push({
      kind: 'running_low',
      value,
      productId: p.productId,
      product: p.name,
      family: p.family,
      usualGapDays: gap,
      lastBought,
      daysSinceBought,
      typicalQuantity: usualQuantity(bought.map((day) => p.days.get(day)!.quantity)),
      yearRevenue,
    });
  }
  return result
    .sort((a, b) => b.value - a.value || a.product.localeCompare(b.product))
    .slice(0, r.maxRunningLow);
}

/** What the CRM invoices say about one sales customer. */
export type CustomerCrm = {
  /** Latest non-empty customer_phone on its CRM invoices (null when the column does not exist). */
  phone: string | null;
  /** Latest non-empty customer_email on its CRM invoices (for the "E-mail" button); default null. */
  email?: string | null;
  /** Overdue amount of the EUR invoices. */
  overdueAmount: number;
  /** Overdue invoices in every currency. */
  overdueInvoices: number;
  /** Overdue invoices not in EUR, and their currencies (default 0 / none). */
  overdueOtherInvoices?: number;
  otherCurrencies?: readonly string[];
  reminders: number;
  needsCall: boolean;
};

export function unpaidReason(crm: CustomerCrm | null | undefined): UnpaidReason | null {
  if (!crm || (crm.overdueInvoices <= 0 && !crm.needsCall)) return null;
  const overdueAmount = cents(Math.max(0, crm.overdueAmount));
  return {
    kind: 'unpaid',
    value: cents(overdueAmount * TODAY_RULES.unpaidFactor),
    overdueAmount,
    overdueInvoices: crm.overdueInvoices,
    overdueOtherInvoices: Math.max(0, crm.overdueOtherInvoices ?? 0),
    otherCurrencies: [...(crm.otherCurrencies ?? [])],
    reminders: crm.reminders,
    needsCall: crm.needsCall,
  };
}

export function promisedReason(promisedOn: string | null, monthly: number): PromisedReason | null {
  if (!promisedOn) return null;
  return { kind: 'promised', value: cents(monthly * TODAY_RULES.promisedFactor), promisedOn };
}

/** Score = sum of the reason values, rounded to cents. */
export function taskScore(reasons: ReadonlyArray<{ value: number }>): number {
  return cents(reasons.reduce((sum, r) => sum + (Number.isFinite(r.value) ? r.value : 0), 0));
}

/** A customer is a task with any reason other than unpaid, or with an invoice that needs a call. */
export function isTask(reasons: readonly TodayReason[]): boolean {
  return reasons.some((r) => r.kind !== 'unpaid' || r.needsCall);
}

// ---------------------------------------------------------------------------------------------
// Suggested order
// ---------------------------------------------------------------------------------------------

export type SuggestedProduct = {
  productId: number | null;
  name: string;
  family: string;
  /** Order days it was bought on, out of `outOf` (the last 6 order days, or all when fewer than 4). */
  times: number;
  outOf: number;
  /** Median positive quantity per order day. */
  typicalQuantity: number | null;
  lastBought: string;
  /** Some of its lines are an unchecked product (the name may be a guess). */
  needsReview: boolean;
  /** A running_low reason of the task: shown first, marked "Running low". Absent otherwise. */
  runningLow?: boolean;
};

export type TryFamily = {
  family: string;
  /** Share of the similar customers who buy it (0..1). */
  share: number;
  buyers: number;
  similarCustomers: number;
};

export type SuggestedOrder = {
  /** "Usually orders", most times first (max 6). */
  usual: SuggestedProduct[];
  /** "Stopped": families the customer stopped buying, with their usual quantity. */
  stopped: StoppedFamily[];
  /** "Try": families similar customers buy and this one never did (max 2). */
  tryFamilies: TryFamily[];
};

/** "Usually orders": products bought on >= 2 of the last 6 order days (>= 50 % of all with < 4 order days). */
export function usualProducts(lines: readonly ProductDayLine[], customerDays: readonly string[]): SuggestedProduct[] {
  const r = TODAY_RULES;
  const days = distinctDays(customerDays);
  if (!days.length) return [];
  const few = days.length < r.usualFewOrders;
  const window = few ? days : days.slice(-r.usualRecentOrders);
  const inWindow = new Set(window);

  type Product = { productId: number | null; name: string; family: string; needsReview: boolean; qty: Map<string, number> };
  const products = new Map<string, Product>();
  for (const line of lines) {
    if (!isIsoDay(line.day)) continue;
    const key = line.productId !== null ? `id:${line.productId}` : `name:${line.product}`;
    const p: Product = products.get(key) ?? {
      productId: line.productId,
      name: line.product,
      family: line.family,
      needsReview: false,
      qty: new Map<string, number>(),
    };
    p.qty.set(line.day, (p.qty.get(line.day) ?? 0) + line.quantity);
    if (line.needsReview) p.needsReview = true;
    products.set(key, p);
  }

  const result: SuggestedProduct[] = [];
  for (const p of products.values()) {
    const bought = [...p.qty].filter(([, q]) => q > 0);
    if (!bought.length) continue;
    const times = bought.filter(([day]) => inWindow.has(day)).length;
    const qualifies = few ? times / window.length >= r.usualFewShare : times >= r.usualMinTimes;
    if (!qualifies || times === 0) continue;
    result.push({
      productId: p.productId,
      name: p.name,
      family: p.family,
      times,
      outOf: window.length,
      typicalQuantity: usualQuantity(bought.map(([, q]) => q)),
      lastBought: bought.map(([day]) => day).sort()[bought.length - 1],
      needsReview: p.needsReview,
    });
  }
  return result
    .sort((a, b) => b.times - a.times || b.lastBought.localeCompare(a.lastBought) || a.name.localeCompare(b.name))
    .slice(0, r.maxUsualProducts);
}

/**
 * "Usually orders" with the running-low products first, marked runningLow (in the order of the reasons). A
 * running-low product that is not among the usual ones (bought before the last 6 orders) is added from its
 * reason. Still at most maxUsualProducts.
 */
export function withRunningLowFirst(
  usual: readonly SuggestedProduct[],
  runningLow: readonly RunningLowReason[],
  customerDays: readonly string[],
): SuggestedProduct[] {
  if (!runningLow.length) return [...usual];
  const days = distinctDays(customerDays);
  const window = days.length < TODAY_RULES.usualFewOrders ? days : days.slice(-TODAY_RULES.usualRecentOrders);
  const used = new Set<string>();
  const first = runningLow.map((reason): SuggestedProduct => {
    const key = productKey(reason.productId, reason.product);
    used.add(key);
    const known = usual.find((p) => productKey(p.productId, p.name) === key);
    if (known) return { ...known, runningLow: true };
    return {
      productId: reason.productId,
      name: reason.product,
      family: reason.family,
      times: window.filter((day) => day === reason.lastBought).length,
      outOf: window.length,
      typicalQuantity: reason.typicalQuantity,
      lastBought: reason.lastBought,
      needsReview: false,
      runningLow: true,
    };
  });
  const rest = usual.filter((p) => !used.has(productKey(p.productId, p.name)));
  return [...first, ...rest].slice(0, TODAY_RULES.maxUsualProducts);
}

/** Per customer key: the families it ever bought (positive quantity) and their net revenue. */
export type FamilyRevenueByCustomer = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** Builds FamilyRevenueByCustomer from every customer's lines (unchecked products left out: their family may be a guess). */
export function familyRevenueByCustomer(linesByCustomer: ReadonlyMap<string, readonly ProductDayLine[]>): Map<string, Map<string, number>> {
  const result = new Map<string, Map<string, number>>();
  for (const [key, lines] of linesByCustomer) {
    const revenue = new Map<string, number>();
    const bought = new Set<string>();
    for (const line of lines) {
      if (line.needsReview) continue;
      revenue.set(line.family, (revenue.get(line.family) ?? 0) + line.revenue);
      if (line.quantity > 0) bought.add(line.family);
    }
    result.set(key, new Map([...revenue].filter(([family]) => bought.has(family))));
  }
  return result;
}

/**
 * "Try": families bought by >= 30 % of the similar customers that this customer never bought. Similar =
 * sharing >= 2 of this customer's top-4 families by revenue; nothing when fewer than 3 are similar.
 */
export function tryFamilies(key: string, families: FamilyRevenueByCustomer): TryFamily[] {
  const r = TODAY_RULES;
  const mine = families.get(key);
  if (!mine) return [];
  const top = [...mine]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, r.similarTopFamilies)
    .map(([family]) => family);
  if (top.length < r.similarMinShared) return [];

  const similar: Array<ReadonlyMap<string, number>> = [];
  for (const [other, theirs] of families) {
    if (other === key) continue;
    if (top.filter((family) => theirs.has(family)).length >= r.similarMinShared) similar.push(theirs);
  }
  if (similar.length < r.minSimilarCustomers) return [];

  const buyers = new Map<string, number>();
  for (const theirs of similar) {
    for (const family of theirs.keys()) if (!mine.has(family)) buyers.set(family, (buyers.get(family) ?? 0) + 1);
  }
  return [...buyers]
    .map(([family, count]) => ({ family, share: count / similar.length, buyers: count, similarCustomers: similar.length }))
    .filter((t) => t.share >= r.tryMinShare)
    .sort((a, b) => b.share - a.share || a.family.localeCompare(b.family))
    .slice(0, r.maxTryFamilies);
}

// ---------------------------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------------------------

/** One sales customer as lib/today.ts loads it. */
export type TodayCustomerInput = CustomerReorder & {
  key: string;
  name: string;
  code: string | null;
  /** CRM customer page, when the CRM has this customer. */
  href: string | null;
  /** Revenue excl. VAT of the last 12 months. */
  revenue12m: number;
};

export type LastContact = {
  id: number;
  outcome: ContactOutcome;
  /** Day it was logged. */
  day: string;
  createdAt: string;
  by: string | null;
  note: string | null;
  hideUntil: string;
  /** "No answer" contacts in a row up to now (0 when the latest is something else). */
  noAnswerStreak: number;
};

export type TodayTask = {
  /** Sales customer_key: pass it to logContact. */
  key: string;
  name: string;
  code: string | null;
  href: string | null;
  phone: string | null;
  /** Latest CRM customer_email (null when unknown): the "E-mail" button. */
  email: string | null;
  status: ReorderStatus;
  daysSinceLast: number;
  usualGapDays: number;
  lastOrder: string;
  firstOrder: string;
  /** Distinct order days. */
  orders: number;
  revenue12m: number;
  /** EUR a month (see monthlyValue). */
  monthlyValue: number;
  /** Overdue pending CRM invoices (EUR incl. VAT as stored). */
  overdueAmount: number;
  reasons: TodayReason[];
  /**
   * Sum of the reason values ("EUR X at risk"): monthly revenue at risk (late reorders, running low, stopped
   * families, smaller orders), a share of a new salon's first order and a quarter of the overdue money (both
   * one-off amounts). It ranks the list; the page says "at risk", not "a month".
   */
  score: number;
  lastContact: LastContact | null;
  /** True when a logged contact keeps it off the list until hideUntil. */
  hidden: boolean;
  hideUntil: string | null;
  suggested: SuggestedOrder;
};

export type BuildTodayInput = {
  today: string;
  customers: readonly TodayCustomerInput[];
  /** Per customer key: its order days with amounts. */
  orders: ReadonlyMap<string, readonly OrderDay[]>;
  /** Per customer key: product lines per order day. */
  lines: ReadonlyMap<string, readonly ProductDayLine[]>;
  /** Per customer key: CRM facts (phone, overdue invoices). */
  crm: ReadonlyMap<string, CustomerCrm>;
  /** Per customer key: its latest contacts, newest first. */
  contacts: ReadonlyMap<string, readonly ContactRecord[]>;
  /**
   * False: leave "Usually orders" and "Try" empty (the stopped families are needed for the reasons anyway).
   * For the nav badge and the snapshot of a logged call, which only need the ranking.
   */
  withSuggestions?: boolean;
};

const byName = (a: string, b: string) => a.localeCompare(b, 'nl', { sensitivity: 'base' });

/** Ranks tasks: score high first, then name, then key (stable). */
export function sortTasks<T extends { score: number; name: string; key: string }>(tasks: readonly T[]): T[] {
  return [...tasks].sort((a, b) => b.score - a.score || byName(a.name, b.name) || a.key.localeCompare(b.key));
}

/**
 * Every customer that should be called, split into the visible list and the ones a logged contact hides.
 * Both are ranked with sortTasks.
 */
export function buildTodayTasks(input: BuildTodayInput): { tasks: TodayTask[]; hidden: TodayTask[] } {
  const { today } = input;
  const withSuggestions = input.withSuggestions !== false;
  const families = withSuggestions ? familyRevenueByCustomer(input.lines) : new Map<string, Map<string, number>>();
  const visible: TodayTask[] = [];
  const hidden: TodayTask[] = [];

  for (const customer of input.customers) {
    const orders = input.orders.get(customer.key) ?? [];
    const lines = input.lines.get(customer.key) ?? [];
    const crm = input.crm.get(customer.key) ?? null;
    const contacts = input.contacts.get(customer.key) ?? [];
    const customerDays = distinctDays(orders.map((o) => o.day).concat(customer.lastOrder));
    const monthly = monthlyValue(customer.revenue12m, customer.firstOrder, today);
    const state = contactState(contacts, customer.lastOrder, today);
    const stopped = stoppedFamilies(lines, customerDays, customer.usualGapDays, today);

    const reasons: TodayReason[] = [];
    const promised = promisedReason(state.promisedOn, monthly);
    if (promised) reasons.push(promised);
    const reorder = reorderReason(customer, monthly);
    if (reorder) reasons.push(reorder);
    const newSalon = newSalonReason(orders, reorder, today);
    if (newSalon) reasons.push(newSalon);
    const stoppedReasons = stoppedFamilyReasons(stopped, customer.status);
    // Real order days (a return day is not "ordered something else since"); without amounts: every day.
    const realDays = orders.length ? positiveOrderDays(orders).map((o) => o.day) : customerDays;
    const runningLow = runningLowReasons(lines, realDays, customer.status, new Set(stoppedReasons.map((s) => s.family)), today);
    reasons.push(...runningLow);
    reasons.push(...stoppedReasons);
    const shrinking = shrinkingReason(orders, customer.status, customer.usualGapDays);
    if (shrinking) reasons.push(shrinking);
    const unpaid = unpaidReason(crm);
    if (unpaid) reasons.push(unpaid);
    if (!isTask(reasons)) continue;

    const latest = state.latest;
    const task: TodayTask = {
      key: customer.key,
      name: customer.name,
      code: customer.code,
      href: customer.href,
      phone: crm?.phone ?? null,
      email: crm?.email ?? null,
      status: customer.status,
      daysSinceLast: customer.daysSinceLast,
      usualGapDays: customer.usualGapDays,
      lastOrder: customer.lastOrder,
      firstOrder: customer.firstOrder,
      orders: customer.orders,
      revenue12m: cents(customer.revenue12m),
      monthlyValue: monthly,
      overdueAmount: unpaid?.overdueAmount ?? 0,
      reasons,
      score: taskScore(reasons),
      lastContact: latest
        ? {
            id: latest.id,
            outcome: latest.outcome,
            day: latest.day,
            createdAt: latest.createdAt,
            by: latest.createdBy,
            note: latest.note,
            hideUntil: latest.hideUntil,
            noAnswerStreak: state.noAnswerStreak,
          }
        : null,
      hidden: state.hidden,
      hideUntil: state.hidden && latest ? latest.hideUntil : null,
      suggested: {
        usual: withSuggestions ? withRunningLowFirst(usualProducts(lines, customerDays), runningLow, customerDays) : [],
        stopped,
        tryFamilies: withSuggestions ? tryFamilies(customer.key, families) : [],
      },
    };
    (state.hidden ? hidden : visible).push(task);
  }
  return { tasks: sortTasks(visible), hidden: sortTasks(hidden) };
}

// ---------------------------------------------------------------------------------------------
// Wording (plain English, for the page)
// ---------------------------------------------------------------------------------------------

/** 'EUR 1.234' (the shared money() format without cents). */
export function wholeEuros(value: number): string {
  return money(Math.round(Number.isFinite(value) ? value : 0)).replace(/,00$/, '');
}

/** shortDate of a day, with "this year" taken from `today` (so the wording is stable in tests). */
function day(value: string, today: string): string {
  return shortDate(value, 'date', new Date(`${today}T12:00:00Z`));
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** '5 weeks' (days rounded to whole weeks, at least 1). */
export function weeksText(days: number): string {
  return plural(Math.max(1, Math.round((Number.isFinite(days) ? days : 0) / 7)), 'week', 'weeks');
}

/** True when the usual gap comes from the customer's own orders (else it is REORDER_RULES.defaultGapDays). */
export function hasOrderHabit(orders: number): boolean {
  return orders >= REORDER_RULES.minOrdersForMedian;
}

/** 'Ordered once, 100 days ago' / 'Only 2 orders so far, the last 100 days ago' (no habit to compare with). */
export function fewOrdersText(orders: number, daysSinceLast: number): string {
  const ago = daysSinceLast === 1 ? '1 day ago' : `${daysSinceLast} days ago`;
  return orders <= 1 ? `Ordered once, ${ago}` : `Only ${orders} orders so far, the last ${ago}`;
}

/** One line of plain text per reason. */
export function reasonText(reason: TodayReason, today: string): string {
  switch (reason.kind) {
    case 'reorder':
      if (!hasOrderHabit(reason.orders)) return fewOrdersText(reason.orders, reason.daysSinceLast);
      return reason.status === 'due'
        ? `${plural(Math.max(0, reason.daysPastUsual), 'day', 'days')} past their usual reorder time`
        : `No order for ${reason.daysSinceLast} days (usually every ${reason.usualGapDays})`;
    case 'new_salon':
      return `New salon: first order on ${day(reason.firstOrder, today)} (${wholeEuros(reason.firstAmount)}). Check how it went and help them to a second order.`;
    case 'running_low':
      return `Probably running low on ${reason.product}: usually every ${weeksText(reason.usualGapDays)}, last bought ${weeksText(reason.daysSinceBought)} ago`;
    case 'stopped_family':
      return `Stopped buying ${reason.family} (last on ${day(reason.lastBought, today)})`;
    case 'shrinking':
      return `Orders are getting smaller: last two ${wholeEuros(reason.recentMean)} vs usual ${wholeEuros(reason.usualMedian)}`;
    case 'unpaid': {
      // EUR amounts only; other currencies are counted, never added; no "EUR 0 overdue".
      const parts: string[] = [];
      if (reason.overdueAmount > 0) parts.push(`${wholeEuros(reason.overdueAmount)} overdue`);
      if (reason.overdueOtherInvoices > 0) {
        const currencies = reason.otherCurrencies.length ? ` in ${reason.otherCurrencies.join(', ')}` : '';
        parts.push(`${plural(reason.overdueOtherInvoices, 'invoice', 'invoices')} overdue${currencies}`);
      }
      if (!parts.length) {
        parts.push(reason.overdueInvoices > 0 ? `${plural(reason.overdueInvoices, 'invoice', 'invoices')} overdue` : 'Invoice still unpaid');
      }
      if (reason.reminders > 0) parts.push(`${plural(reason.reminders, 'reminder', 'reminders')} sent`);
      return parts.join(', ');
    }
    case 'promised':
      return `On ${day(reason.promisedOn, today)} they said they would order; no order since`;
    default: {
      const unknown: never = reason;
      throw new Error(`Unknown reason: ${String((unknown as { kind?: unknown }).kind)}`);
    }
  }
}

/** True for the reason that is money overdue (the only one shown in red). */
export function isMoneyReason(reason: TodayReason): boolean {
  return reason.kind === 'unpaid';
}

/** One reason line of a card or the digest. */
export type ReasonLine = { kind: TodayReason['kind']; text: string; money: boolean };

/**
 * The reason lines of a task, in order (reasonText). Running-low products after the first share one line,
 * "Also running low: A, B", right after the first, so a card does not get three long lines for them (the
 * suggested order marks every one).
 */
export function reasonLines(reasons: readonly TodayReason[], today: string): ReasonLine[] {
  const lines: ReasonLine[] = [];
  const moreLow: string[] = [];
  let firstLow = -1;
  for (const reason of reasons) {
    if (reason.kind === 'running_low' && firstLow >= 0) {
      moreLow.push(reason.product);
      continue;
    }
    if (reason.kind === 'running_low') firstLow = lines.length;
    lines.push({ kind: reason.kind, text: reasonText(reason, today), money: isMoneyReason(reason) });
  }
  if (moreLow.length) lines.splice(firstLow + 1, 0, { kind: 'running_low', text: `Also running low: ${moreLow.join(', ')}`, money: false });
  return lines;
}

/** 'today', 'yesterday', '3 days ago'. */
export function daysAgoText(fromDay: string, today: string): string {
  const days = daysBetween(fromDay, today);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/** 'No answer 2 days ago, tried 2 times' / 'Talked yesterday'. */
export function lastContactText(contact: Pick<LastContact, 'outcome' | 'day' | 'noAnswerStreak'>, today: string): string {
  const text = `${CONTACT_OUTCOME_LABELS[contact.outcome]} ${daysAgoText(contact.day, today)}`;
  return contact.outcome === 'no_answer' && contact.noAnswerStreak >= 2 ? `${text}, tried ${contact.noAnswerStreak} times` : text;
}

/** Header line: '8 salons to call, EUR 2.140 at risk' (the score mixes monthly and one-off money: TodayTask.score). */
export function todaySummary(count: number, totalScore: number): string {
  if (count <= 0) return 'Nobody to call today.';
  return `${plural(count, 'salon', 'salons')} to call, ${wholeEuros(totalScore)} at risk`;
}

/** The empty list's text (under "Nobody to call"), true whatever made the list empty. */
export const TODAY_EMPTY_TEXT = 'No salon is due for a reorder and no invoice needs a call.';

/** The empty list's text; `hiddenCount` salons are only off the list because a call was logged or snoozed. */
export function todayEmptyText(hiddenCount: number): string {
  if (hiddenCount <= 0) return TODAY_EMPTY_TEXT;
  return `${plural(hiddenCount, 'salon is', 'salons are')} off the list for now: a call was logged or they were snoozed.`;
}

/** Shown on disabled outcome buttons while migration 004 is not applied. */
export const CONTACTS_MISSING_TEXT = 'Call log needs database update 004';

/** The error when 'messaged' is logged on a database with 004 but not 005 (its CHECK refuses the outcome). */
export const MESSAGED_MISSING_TEXT = 'Sent a message needs database update 005. Log it as Talked for now.';

// ---------------------------------------------------------------------------------------------
// Stats: what worked
// ---------------------------------------------------------------------------------------------

export type StatsDays = (typeof TODAY_RULES.statsDaysOptions)[number];

/** The stats window from ?stats= ('90' -> 90); anything else is the default (30). */
export function parseStatsDays(value: string | string[] | undefined | null): StatsDays {
  const first = Array.isArray(value) ? value[0] : value;
  const days = typeof first === 'string' && /^\d{1,3}$/.test(first.trim()) ? Number(first.trim()) : NaN;
  return (TODAY_RULES.statsDaysOptions as readonly number[]).includes(days) ? (days as StatsDays) : TODAY_RULES.statsDays;
}

/** One line of the "What worked" table: calls with this outcome / reason / person, and how many were followed by an order. */
export type WorkedRow = {
  /** Outcome, reason kind ('none' when the call has no saved reasons) or person ('' when unknown). */
  key: string;
  calls: number;
  /** Calls followed by a counted invoice within TODAY_RULES.orderedWithinDays days. */
  ordered: number;
};

export type WorkedStats = { byOutcome: WorkedRow[]; byReason: WorkedRow[]; byPerson: WorkedRow[] };

/** A row of the grouped stats query: which grouping ('outcome' | 'reason' | 'person'), its key and counts. */
export type WorkedQueryRow = { dim: string; key: string | null; calls: number | string; ordered: number | string };

/**
 * Splits the grouped stats rows into the three tables, most calls first (then the most orders, then the key).
 * Unknown groupings, rows without calls and unknown outcomes are left out; a call can count for several
 * reasons (its snapshot), so the reason rows may add up to more than the calls.
 */
export function groupWorkedRows(rows: readonly WorkedQueryRow[]): WorkedStats {
  const result: WorkedStats = { byOutcome: [], byReason: [], byPerson: [] };
  for (const row of rows) {
    const calls = Math.max(0, Math.trunc(Number(row.calls) || 0));
    if (!calls) continue;
    const ordered = Math.min(calls, Math.max(0, Math.trunc(Number(row.ordered) || 0)));
    const key = row.key ?? '';
    if (row.dim === 'outcome') {
      if (isContactOutcome(key)) result.byOutcome.push({ key, calls, ordered });
    } else if (row.dim === 'reason') {
      result.byReason.push({ key: key || 'none', calls, ordered });
    } else if (row.dim === 'person') {
      result.byPerson.push({ key, calls, ordered });
    }
  }
  const sort = (list: WorkedRow[]) => list.sort((a, b) => b.calls - a.calls || b.ordered - a.ordered || a.key.localeCompare(b.key));
  sort(result.byOutcome);
  sort(result.byReason);
  sort(result.byPerson);
  return result;
}

/** Label of a "What worked" reason key (REASON_LABELS; an unknown kind is shown as it is). */
export function workedReasonLabel(key: string): string {
  return (REASON_LABELS as Record<string, string>)[key] ?? key;
}
