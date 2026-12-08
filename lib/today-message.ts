// Contact by message from the Today list: the Dutch message prefilled for e-mail and WhatsApp, the mailto:
// and wa.me links, and the phone normalisation behind them. Pure (no DB, no DOM), so it is unit-tested in
// tests/today-message.test.ts and safe in client components.
//
// The message is written for the salon (Dutch, polite "u"). A sales message never mentions money owed: the
// short payment line is used only when unpaid is the task's only reason. Opening a link logs nothing; the
// operator logs "Sent a message" (outcome 'messaged') afterwards.

import type { TodayReason, TodayTask } from './today-logic';

// ---------------------------------------------------------------------------------------------
// Phone and e-mail
// ---------------------------------------------------------------------------------------------

/** Characters a phone field may hold besides digits (a leading + is checked separately). */
const PHONE_SHAPE = /^\+?[\d\s().-]+$/;

/** Between two numbers in one phone field: "/", ";", ",", "|", " of " or " or ". */
const PHONE_SEPARATOR = /\s*(?:[/;,|]|\s(?:of|or|en)\s)\s*/i;

/** One number of a phone field, or null (see whatsAppNumber). */
function oneWhatsAppNumber(part: string): string | null {
  const raw = part.trim();
  if (!raw || raw.length > 40 || !PHONE_SHAPE.test(raw)) return null;
  const digits = raw.replace(/\D/g, '');
  let international: string;
  if (raw.startsWith('+') || digits.startsWith('00')) {
    // "+32 (0)470 ...": the bracketed 0 is the trunk prefix, never dialled from abroad.
    international = raw.replace(/\(\s*0\s*\)/g, '').replace(/\D/g, '');
    if (!raw.startsWith('+')) international = international.slice(2);
  } else if (digits.startsWith('06')) {
    international = `31${digits.slice(1)}`;
  } else {
    // A national number that is not a Dutch mobile: a landline (rarely on WhatsApp), or a foreign number saved
    // without its country code (a Belgian 0475 ... would become a Dutch number of someone else).
    return null;
  }
  if (international.startsWith('310')) international = `31${international.slice(3)}`;
  // Dutch: mobile numbers only (316 + 8 digits); landlines are rarely on WhatsApp.
  if (international.startsWith('31')) return /^316\d{8}$/.test(international) ? international : null;
  return /^[1-9]\d{7,14}$/.test(international) ? international : null;
}

/**
 * The number for https://wa.me/<number>: digits only, with the country code, or null when the field holds no
 * clear WhatsApp number. Dutch numbers count only as mobiles: +31 6..., 0031 6... and 06... become 316... with
 * 8 more digits ("+31 (0)6 ..." drops the 0); a Dutch landline gives null. Other countries need + or 00 and
 * give 8..15 digits ("+32 (0)470 ..." drops the bracketed 0). A national number that is not 06 gives null: it
 * may be a landline or a foreign number without its country code. A field with two numbers ("06-... / 010-...")
 * gives the first one that works. Letters or a number without 0 or a country code give null.
 */
export function whatsAppNumber(phone: string | null | undefined): string | null {
  if (typeof phone !== 'string') return null;
  const raw = phone.trim();
  if (!raw || raw.length > 100) return null;
  for (const part of raw.split(PHONE_SEPARATOR).slice(0, 4)) {
    const number = oneWhatsAppNumber(part);
    if (number) return number;
  }
  return null;
}

// Safe in a mailto: address once the local part is percent-encoded; no %, #, ?, & or spaces.
const EMAIL = /^[A-Za-z0-9.!$'*+/=^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/** The first valid address of a CRM e-mail field (it may hold several, separated by ; , or spaces), or null. */
export function firstEmail(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  for (const part of value.split(/[;,\s]+/)) {
    const address = part.trim().replace(/^<|>$/g, '');
    if (address.length <= 254 && EMAIL.test(address)) return address;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// The message
// ---------------------------------------------------------------------------------------------

export const MESSAGE_SIGNATURE = 'Met vriendelijke groet,\nPlus Tensions';
export const MESSAGE_SUBJECTS = {
  sales: 'Tijd voor een nieuwe bestelling?',
  new_salon: 'Hoe bevalt uw eerste bestelling?',
  payment: 'Openstaande factuur',
} as const;

/** Order lines in the message at most (the suggested order has up to 6). */
export const MESSAGE_MAX_LINES = 6;

export type ContactMessage = {
  /** 'payment': unpaid is the only reason; 'sales': everything else (never mentions money owed). */
  kind: 'sales' | 'payment';
  subject: string;
  /** Plain text, lines separated by \n. */
  body: string;
};

/** A UTF-16 surrogate without its partner (encodeURIComponent throws on one). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * One line of text: control characters and line breaks become spaces, spaces collapse, at most `max`
 * characters. Cut by code points, so an emoji is never split in half, and any lone surrogate becomes U+FFFD:
 * the result is always safe for encodeURIComponent.
 */
export function cleanText(value: string | null | undefined, max = 80): string {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(LONE_SURROGATE, '\ufffd')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, Math.max(0, max)).join('').trim();
}

const NL_DAY = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const NL_NUMBER = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 1 });

/** '3 november' for '2026-11-03'. */
export function dutchDay(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : NL_DAY.format(date);
}

/** The reason the sales message is about: the first by this order (unpaid never). */
const MAIN_REASON_ORDER: ReadonlyArray<TodayReason['kind']> = ['promised', 'new_salon', 'running_low', 'reorder', 'stopped_family', 'shrinking'];

export function mainSalesReason(reasons: readonly TodayReason[]): TodayReason | null {
  for (const kind of MAIN_REASON_ORDER) {
    const found = reasons.find((r) => r.kind === kind);
    if (found) return found;
  }
  return null;
}

/** One kind sentence for the main reason (Dutch). Never about money owed. */
export function reasonSentence(reason: TodayReason | null): string {
  if (!reason) return 'Ik wilde even horen hoe het gaat en of u nog iets nodig heeft.';
  switch (reason.kind) {
    case 'promised':
      return `Op ${dutchDay(reason.promisedOn)} gaf u aan dat u een nieuwe bestelling wilde plaatsen. Ik help u daar graag mee.`;
    case 'new_salon':
      return `Op ${dutchDay(reason.firstOrder)} plaatste u uw eerste bestelling bij ons. Ik ben benieuwd hoe de producten bevallen.`;
    case 'running_low':
      return `Uw voorraad ${cleanText(reason.product)} is waarschijnlijk bijna op.`;
    case 'reorder':
      return 'Het is alweer een tijdje geleden dat u voor het laatst bij ons bestelde. Misschien is het tijd om uw voorraad aan te vullen.';
    case 'stopped_family':
      return `Ik zag dat u ${cleanText(reason.family)} al een tijdje niet meer heeft besteld.`;
    case 'shrinking':
      return 'Ik wilde even nagaan of u nog alles op voorraad heeft.';
    case 'unpaid':
      return 'Ik wilde even horen hoe het gaat en of u nog iets nodig heeft.';
    default: {
      const unknown: never = reason;
      throw new Error(`Unknown reason: ${String((unknown as { kind?: unknown }).kind)}`);
    }
  }
}

/** '- 6x MOOD COLOR CREAM 8/43' per suggested product (running low first; unchecked names left out). */
export function orderLines(suggested: TodayTask['suggested'] | null | undefined): string[] {
  if (!suggested) return [];
  const lines: string[] = [];
  for (const product of suggested.usual) {
    if (product.needsReview) continue;
    const name = cleanText(product.name);
    if (!name) continue;
    const qty = product.typicalQuantity;
    lines.push(qty !== null && Number.isFinite(qty) && qty > 0 ? `- ${NL_NUMBER.format(qty)}x ${name}` : `- ${name}`);
    if (lines.length >= MESSAGE_MAX_LINES) break;
  }
  return lines;
}

/**
 * The prefilled message of a task: "Beste <salon>," + one sentence for the main reason + the suggested
 * order lines + "Zal ik dit voor u klaarzetten?" + signature. When unpaid is the only reason it is a short,
 * polite payment line instead (no order). Short on purpose: the operator edits it before sending.
 */
export function buildContactMessage(task: Pick<TodayTask, 'name' | 'reasons' | 'suggested'>): ContactMessage {
  const name = cleanText(task.name);
  const greeting = name ? `Beste ${name},` : 'Beste klant,';
  const reasons = task.reasons ?? [];
  const onlyUnpaid = reasons.length > 0 && reasons.every((r) => r.kind === 'unpaid');

  if (onlyUnpaid) {
    const body = [
      greeting,
      '',
      'Volgens onze administratie staat er nog een factuur van u open. Wilt u daar even naar kijken? Is de betaling al onderweg, dan kunt u dit bericht negeren.',
      '',
      MESSAGE_SIGNATURE,
    ].join('\n');
    return { kind: 'payment', subject: MESSAGE_SUBJECTS.payment, body };
  }

  const main = mainSalesReason(reasons);
  const newSalon = main?.kind === 'new_salon';
  const lines = orderLines(task.suggested);
  const parts = [greeting, '', reasonSentence(main), ''];
  if (lines.length) {
    parts.push(newSalon ? 'Uw eerste bestelling:' : 'Uw gebruikelijke bestelling:', ...lines, '');
    parts.push(newSalon ? 'Heeft u nog vragen? Of zal ik dit nog eens voor u klaarzetten?' : 'Zal ik dit voor u klaarzetten?');
  } else {
    parts.push(newSalon ? 'Heeft u nog vragen? Of zal ik een nieuwe bestelling voor u klaarzetten?' : 'Zal ik een nieuwe bestelling voor u klaarzetten?');
  }
  parts.push('', MESSAGE_SIGNATURE);
  return { kind: 'sales', subject: newSalon ? MESSAGE_SUBJECTS.new_salon : MESSAGE_SUBJECTS.sales, body: parts.join('\n') };
}

// ---------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------

/** mailto: link with subject and body (line breaks as CRLF, as RFC 6068 asks), or null without a valid address. */
export function mailtoHref(email: string | null | undefined, message: Pick<ContactMessage, 'subject' | 'body'>): string | null {
  const address = firstEmail(email);
  if (!address) return null;
  const at = address.lastIndexOf('@');
  const to = `${encodeURIComponent(address.slice(0, at))}@${address.slice(at + 1)}`;
  const body = message.body.replace(/\r?\n/g, '\r\n');
  return `mailto:${to}?subject=${encodeURIComponent(message.subject)}&body=${encodeURIComponent(body)}`;
}

/** https://wa.me/<number>?text=... or null when the phone is not a clear number (see whatsAppNumber). */
export function whatsAppHref(phone: string | null | undefined, message: Pick<ContactMessage, 'body'>): string | null {
  const number = whatsAppNumber(phone);
  if (!number) return null;
  return `https://wa.me/${number}?text=${encodeURIComponent(message.body)}`;
}

export type ContactLinks = {
  message: ContactMessage;
  /** null: no (valid) e-mail address / phone number, so no button. */
  mailto: string | null;
  whatsapp: string | null;
};

/** Everything the message buttons of one task need. */
export function contactLinks(task: Pick<TodayTask, 'name' | 'reasons' | 'suggested' | 'email' | 'phone'>): ContactLinks {
  const message = buildContactMessage(task);
  return { message, mailto: mailtoHref(task.email, message), whatsapp: whatsAppHref(task.phone, message) };
}
