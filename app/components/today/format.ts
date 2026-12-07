// Pure text helpers of the Today list and the "Calls" section of a customer page (no JSX, so unit tests
// can import them, and safe in client components).

import { shortDate } from '@/lib/format';
import {
  CONTACT_OUTCOME_LABELS,
  TODAY_RULES,
  wholeEuros,
  type ContactOutcome,
  type StoppedFamily,
  type SuggestedProduct,
  type TryFamily,
} from '@/lib/today-logic';

/** The outcome buttons, in order (Snooze has its own date picker). */
export const OUTCOME_BUTTONS: ReadonlyArray<Exclude<ContactOutcome, 'snoozed'>> = ['ordered', 'will_order', 'called', 'no_answer', 'not_interested'];

export const UNDO_TOO_LATE_TEXT = `This call can no longer be undone. Calls can be undone for ${TODAY_RULES.undoMinutes} minutes by the person who logged them.`;

/** shortDate of a calendar day, "this year" taken from `today` (stable in tests and between server and browser). */
export function dayText(value: string | null | undefined, today: string): string {
  return shortDate(value, 'date', new Date(`${today}T12:00:00Z`));
}

/** Link to the Today page with its two switches (all tasks, snoozed ones). */
export function todayHref({ all, hidden }: { all?: boolean; hidden?: boolean } = {}): string {
  const params = new URLSearchParams();
  if (all) params.set('all', '1');
  if (hidden) params.set('hidden', '1');
  const text = params.toString();
  return text ? `/today?${text}` : '/today';
}

/** True for the query flag values '1' / 'true' (first value when repeated). */
export function flagParam(value: string | string[] | undefined): boolean {
  const first = Array.isArray(value) ? value[0] : value;
  return first === '1' || first === 'true';
}

/** 'Logged: No answer. Back on the list on 10 Dec.' */
export function loggedText(outcome: ContactOutcome, hideUntil: string, today: string): string {
  return `Logged: ${CONTACT_OUTCOME_LABELS[outcome]}. Back on the list on ${dayText(hideUntil, today)}.`;
}

/** 'Usually 6, on 4 of the last 6 orders, last on 3 Oct'. */
export function usualProductText(product: SuggestedProduct, today: string): string {
  const parts: string[] = [];
  if (product.typicalQuantity !== null) parts.push(`usually ${quantity(product.typicalQuantity)}`);
  parts.push(`on ${product.times} of the last ${product.outOf} orders`);
  parts.push(`last on ${dayText(product.lastBought, today)}`);
  return capitalise(parts.join(', '));
}

/** 'Usually 12, last on 3 Oct, EUR 840 in the year before'. */
export function stoppedFamilyText(family: StoppedFamily, today: string): string {
  const parts: string[] = [];
  if (family.typicalQuantity !== null) parts.push(`usually ${quantity(family.typicalQuantity)}`);
  parts.push(`last on ${dayText(family.lastBought, today)}`);
  if (family.yearRevenue > 0) parts.push(`${wholeEuros(family.yearRevenue)} in the year before`);
  return capitalise(parts.join(', '));
}

/** 'Bought by 4 of 9 similar salons'. */
export function tryFamilyText(family: TryFamily): string {
  return `Bought by ${family.buyers} of ${family.similarCustomers} similar salons`;
}

/** '42%' of the called salons that ordered; '' when nobody was called. */
export function orderedShare(ordered: number, called: number): string {
  return called > 0 ? `${Math.round((ordered / called) * 100)}%` : '';
}

const QUANTITY = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
function quantity(value: number): string {
  return QUANTITY.format(value);
}

function capitalise(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}
