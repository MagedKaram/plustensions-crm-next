// Pure text helpers of the Today list and the "Calls" section of a customer page (no JSX, so unit tests
// can import them, and safe in client components).

import { shortDate } from '@/lib/format';
import {
  CONTACT_OUTCOME_LABELS,
  TODAY_RULES,
  wholeEuros,
  workedReasonLabel,
  type ContactOutcome,
  type StatsDays,
  type StoppedFamily,
  type SuggestedProduct,
  type TodayTask,
  type TryFamily,
  type WorkedStats,
} from '@/lib/today-logic';
import { contactLinks } from '@/lib/today-message';

/** The outcome buttons, in order (Snooze has its own date picker). "Sent a message" needs database update 005. */
export const OUTCOME_BUTTONS: ReadonlyArray<Exclude<ContactOutcome, 'snoozed'>> = [
  'ordered',
  'will_order',
  'called',
  'messaged',
  'no_answer',
  'not_interested',
];

export const UNDO_TOO_LATE_TEXT = `This call can no longer be undone. Calls can be undone for ${TODAY_RULES.undoMinutes} minutes by the person who logged them.`;

/** shortDate of a calendar day, "this year" taken from `today` (stable in tests and between server and browser). */
export function dayText(value: string | null | undefined, today: string): string {
  return shortDate(value, 'date', new Date(`${today}T12:00:00Z`));
}

/**
 * Link to the Today page with its switches: all tasks, the salons off the list, and the stats window
 * (?stats=90). `stats` is put in the link whenever given (the page opens "What worked" when the link names a
 * window); leave it out to get the default 30 days.
 */
export function todayHref({ all, hidden, stats }: { all?: boolean; hidden?: boolean; stats?: StatsDays | null } = {}): string {
  const params = new URLSearchParams();
  if (all) params.set('all', '1');
  if (hidden) params.set('hidden', '1');
  if (stats) params.set('stats', String(stats));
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

// ---------------------------------------------------------------------------------------------
// Messages (e-mail, WhatsApp, copy)
// ---------------------------------------------------------------------------------------------

/** What the message buttons of one card need (plain strings, so the server can pass it to the client). */
export type MessageLinks = {
  subject: string;
  body: string;
  /** mailto: link, or null without a valid e-mail address. */
  mailto: string | null;
  /** https://wa.me/... link, or null without a clear phone number. */
  whatsapp: string | null;
};

/**
 * The message buttons of a task (lib/today-message builds the Dutch text and the links), or null when they
 * cannot be built: one odd name or product then hides that card's message buttons instead of failing the page.
 */
export function messageLinks(task: Pick<TodayTask, 'name' | 'reasons' | 'suggested' | 'email' | 'phone'>): MessageLinks | null {
  try {
    const links = contactLinks(task);
    return { subject: links.message.subject, body: links.message.body, mailto: links.mailto, whatsapp: links.whatsapp };
  } catch (error) {
    // No customer data in the log line.
    console.error('today: message links could not be built', error instanceof Error ? error.name : typeof error);
    return null;
  }
}

/** True when the task is a salon after its first order (card badge "New salon"). */
export function isNewSalon(task: Pick<TodayTask, 'reasons'>): boolean {
  return task.reasons.some((reason) => reason.kind === 'new_salon');
}

/** Which message button was used last: the hint under the buttons depends on it. */
export type MessageChannel = 'email' | 'whatsapp' | 'copied' | 'copy_by_hand';

/**
 * The one-line hint after a message button was used. With `canLog` the "Log: Sent a message" button follows
 * it, so it ends with the question "Sent it?"; without it there is nothing to answer, so no question.
 */
export function messageHintText(channel: MessageChannel, canLog = true): string {
  const ask = canLog ? ' Sent it?' : '';
  switch (channel) {
    case 'email':
      return `Your e-mail app should have opened with the message.${ask}`;
    case 'whatsapp':
      return `WhatsApp should have opened with the message.${ask}`;
    case 'copied':
      return `Message copied. Paste it in any app.${ask}`;
    case 'copy_by_hand':
      return `Copying is blocked here: select the message below and copy it.${ask}`;
    default: {
      const unknown: never = channel;
      return String(unknown);
    }
  }
}

/** Shown when a salon has neither a valid e-mail address nor a WhatsApp (mobile) number (see whatsAppNumber). */
export const NO_MESSAGE_ADDRESS_TEXT = 'No e-mail address or WhatsApp number on file: copy the message instead.';

// ---------------------------------------------------------------------------------------------
// "What worked"
// ---------------------------------------------------------------------------------------------

export type WorkedDimension = 'outcome' | 'reason' | 'person';

/** The label of a row of the "What worked" table. */
export function workedRowLabel(dimension: WorkedDimension, key: string): string {
  if (dimension === 'outcome') return (CONTACT_OUTCOME_LABELS as Record<string, string>)[key] ?? key;
  if (dimension === 'reason') return workedReasonLabel(key);
  return key.trim() ? key : 'Unknown';
}

/**
 * The closed "What worked" line: '12 calls and messages, 3 of 9 ordered later (33%)'. Calls logged as
 * "Ordered" are counted but left out of the share: they took the order on the call, so they would always
 * count as a success. Without calls in the window: 'No calls or messages in the last 30 days'.
 */
export function workedSummaryText(worked: Pick<WorkedStats, 'byOutcome'>, days: number): string {
  const calls = worked.byOutcome.reduce((sum, row) => sum + row.calls, 0);
  if (calls <= 0) return `No calls or messages in the last ${days} days`;
  const callText = calls === 1 ? '1 call or message' : `${calls} calls and messages`;
  const rest = worked.byOutcome.filter((row) => row.key !== 'ordered');
  const base = rest.reduce((sum, row) => sum + row.calls, 0);
  if (base <= 0) return `${callText}, all logged as ${CONTACT_OUTCOME_LABELS.ordered}`;
  const ordered = rest.reduce((sum, row) => sum + Math.min(Math.max(row.ordered, 0), row.calls), 0);
  return `${callText}, ${ordered} of ${base} ordered later (${workedPercent(ordered, base)}%)`;
}

/** Share of the calls followed by an order, as a whole percentage (0 without calls). */
export function workedPercent(ordered: number, calls: number): number {
  if (!(calls > 0)) return 0;
  return Math.round((Math.min(Math.max(ordered, 0), calls) / calls) * 100);
}
