// The morning digest of the Today list: what GET /api/today/digest answers to the n8n "Today Digest" flow,
// which posts `text` to Telegram (parse_mode HTML) on weekday mornings. Pure (no DB, no env reads except
// in digestSecret), so it is unit-tested in tests/today-digest.test.ts.
//
// The route has no session (n8n calls it): the middleware lets exactly GET /api/today/digest through and the
// route checks the X-Digest-Secret header against REMINDER_WEBHOOK_SECRET (the secret the CRM and n8n
// already share), timing-safe. Links in the text are absolute only when CRM_PUBLIC_URL is a valid
// http(s) URL; without it the text has no links (Telegram cannot open a relative link).
//
// Telegram HTML: every value is escaped (& < > "), and emoji, U+FE0F and the other emoji joiners/modifiers
// are removed from the values, so the message never carries an emoji whatever the database holds.

import { safeEqual } from './password';
import { cleanText } from './today-message';
import { reasonLines, todaySummary, wholeEuros, type TodayTask } from './today-logic';

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------

export const DIGEST_RULES = {
  /** Salons in `top` and in the message. */
  top: 5,
  /** Reason lines per salon in the message (the JSON `top[].reasons` has all of them). */
  reasonsPerSalon: 3,
  /** Characters at most per value (the visible text stays far under Telegram's 4096). */
  nameMax: 80,
  codeMax: 40,
  reasonMax: 160,
  /** REMINDER_WEBHOOK_SECRET shorter than this counts as not configured (same minimum as lib/n8n.ts). */
  minSecretLength: 16,
} as const;

/** The request header n8n sends the shared secret in (header names are case-insensitive). */
export const DIGEST_SECRET_HEADER = 'x-digest-secret';

/** 503 text: the CRM has no usable REMINDER_WEBHOOK_SECRET. */
export const DIGEST_NOT_CONFIGURED_TEXT = 'The Today digest is not configured: set REMINDER_WEBHOOK_SECRET.';

/** 401 text: header missing or wrong. */
export const DIGEST_UNAUTHORIZED_TEXT = 'Unauthorized';

// ---------------------------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------------------------

/**
 * The configured secret (trimmed), or '' when it is missing, shorter than 16 characters or still the
 * .env.example placeholder ("change-this..."): fail closed, the route answers 503.
 */
export function digestSecret(value: string | undefined | null = process.env.REMINDER_WEBHOOK_SECRET): string {
  const secret = typeof value === 'string' ? value.trim() : '';
  if (secret.length < DIGEST_RULES.minSecretLength || /^change-this/i.test(secret)) return '';
  return secret;
}

/** True when the header value equals the secret (constant time; an empty header or secret never matches). */
export function digestSecretMatches(given: string | null | undefined, secret: string): boolean {
  const value = typeof given === 'string' ? given.trim() : '';
  if (!value || !secret) return false;
  return safeEqual(value, secret);
}

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------

/** Telegram HTML escaping: & < > and " (for href attributes). */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Emoji, their variation selector U+FE0F, zero-width joiner, keycap, skin tones and flag letters. */
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}]/gu;

/** One clean line of at most `max` characters, without emoji (see cleanText). Not escaped. */
export function digestValue(value: string | null | undefined, max: number): string {
  if (typeof value !== 'string') return '';
  return cleanText(value.replace(EMOJI, ' '), max);
}

/**
 * The origin links are built from: CRM_PUBLIC_URL when it is an http(s) URL (path, query and trailing slash
 * dropped), else null (no links).
 */
export function digestOrigin(value: string | undefined | null = process.env.CRM_PUBLIC_URL): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

const EN_DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

/** 'Tuesday 8 December' for '2026-12-08'. */
export function digestDateText(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : EN_DAY.format(date).replace(',', '');
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------------------------
// The digest
// ---------------------------------------------------------------------------------------------

export type DigestItem = {
  name: string;
  code: string | null;
  /** The reason lines of the card (reasonLines: extra running-low products share one line), not escaped. */
  reasons: string[];
  /** EUR at risk (TodayTask.score). */
  value: number;
  /** Absolute customer page link when CRM_PUBLIC_URL is set, else the relative path; null without a page. */
  href: string | null;
};

export type Digest = {
  /** 'YYYY-MM-DD' (Europe/Amsterdam). */
  date: string;
  /** Salons on today's list (visible ones: a logged or snoozed call keeps a salon off it). n8n sends only when > 0. */
  count: number;
  /** EUR at risk over the whole list (TodayData.totalScore). */
  atRisk: number;
  /** The first DIGEST_RULES.top salons, ranked like the page. */
  top: DigestItem[];
  /** The Telegram message (HTML, every value escaped, no emoji). */
  text: string;
};

export type DigestInput = {
  today: string;
  tasks: ReadonlyArray<Pick<TodayTask, 'name' | 'code' | 'href' | 'reasons' | 'score'>>;
  totalScore: number;
};

function link(href: string | null, label: string): string {
  return href ? `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>` : escapeHtml(label);
}

/** The JSON of GET /api/today/digest, `text` included. `origin` from digestOrigin(). */
export function buildDigest(input: DigestInput, origin: string | null): Digest {
  const tasks = input.tasks ?? [];
  const count = tasks.length;
  const atRisk = Math.round((Number(input.totalScore) || 0) * 100) / 100;

  const top: DigestItem[] = tasks.slice(0, DIGEST_RULES.top).map((task) => {
    const path = typeof task.href === 'string' && task.href.startsWith('/') ? task.href : null;
    return {
      name: digestValue(task.name, DIGEST_RULES.nameMax) || 'Unnamed salon',
      code: digestValue(task.code, DIGEST_RULES.codeMax) || null,
      reasons: reasonLines(task.reasons ?? [], input.today)
        .map((line) => digestValue(line.text, DIGEST_RULES.reasonMax))
        .filter(Boolean),
      value: Math.round((Number(task.score) || 0) * 100) / 100,
      href: path ? (origin ? `${origin}${path}` : path) : null,
    };
  });

  const summary = count > 0 ? todaySummary(count, atRisk) : 'nobody to call';
  const lines: string[] = [`<b>Today: ${escapeHtml(summary)}</b>`, escapeHtml(digestDateText(input.today))];
  top.forEach((item, index) => {
    const absolute = item.href && origin && item.href.startsWith(origin) ? item.href : null;
    const code = item.code ? ` (${escapeHtml(item.code)})` : '';
    lines.push('', `${index + 1}. <b>${link(absolute, item.name)}</b>${code}, ${escapeHtml(wholeEuros(item.value))}`);
    for (const reason of item.reasons.slice(0, DIGEST_RULES.reasonsPerSalon)) lines.push(`- ${escapeHtml(reason)}`);
    const more = item.reasons.length - DIGEST_RULES.reasonsPerSalon;
    if (more > 0) lines.push(`- ${escapeHtml(plural(more, 'more reason', 'more reasons'))}`);
  });

  const rest = count - top.length;
  if (count > 0) {
    lines.push('');
    if (rest > 0) lines.push(escapeHtml(`And ${plural(rest, 'more salon', 'more salons')}.`));
    lines.push(origin ? link(`${origin}/today`, "Open today's list") : escapeHtml('Open Today in the CRM.'));
  }

  return { date: input.today, count, atRisk, top, text: lines.join('\n') };
}
