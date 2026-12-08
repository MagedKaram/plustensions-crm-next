// Today v2, UI helpers (app/components/today/format.ts): the "Sent a message" button, the stats switch in the
// page links, the message buttons' links and hint, the "New salon" badge and the "What worked" table wording.
// The components themselves only render these values.

import { describe, expect, it, vi } from 'vitest';
import {
  isNewSalon,
  messageHintText,
  messageLinks,
  NO_MESSAGE_ADDRESS_TEXT,
  OUTCOME_BUTTONS,
  todayHref,
  workedPercent,
  workedRowLabel,
  workedSummaryText,
  type MessageChannel,
} from '@/app/components/today/format';
import { CONTACT_OUTCOME_LABELS, CONTACT_OUTCOMES, REASON_KINDS, REASON_LABELS, type SuggestedOrder, type TodayReason } from '@/lib/today-logic';
import { buildContactMessage } from '@/lib/today-message';

const reorder: TodayReason = { kind: 'reorder', value: 100, status: 'due', daysSinceLast: 50, usualGapDays: 30, daysPastUsual: 20, chance: 1, orders: 5 };
const newSalon: TodayReason = { kind: 'new_salon', value: 252, firstOrder: '2026-11-03', firstAmount: 420, daysSinceFirst: 35 };
const suggested: SuggestedOrder = {
  usual: [
    {
      productId: 7,
      name: 'TEST CREAM 8/43',
      family: 'TEST CREAM',
      times: 4,
      outOf: 6,
      typicalQuantity: 6,
      lastBought: '2026-10-06',
      needsReview: false,
      runningLow: true,
    },
  ],
  stopped: [],
  tryFamilies: [],
};
const task = {
  name: 'Salon Voorbeeld',
  reasons: [reorder],
  suggested,
  email: 'info@voorbeeld.example',
  phone: '06 12345678',
};

/** Emoji and the variation selector U+FE0F (never in UI text either). */
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}️]/u;

describe('outcome buttons', () => {
  it('has "Sent a message" after Talked, and Snooze stays out (it has its own date picker)', () => {
    expect(OUTCOME_BUTTONS).toEqual(['ordered', 'will_order', 'called', 'messaged', 'no_answer', 'not_interested']);
    expect(CONTACT_OUTCOME_LABELS.messaged).toBe('Sent a message');
    expect(OUTCOME_BUTTONS).not.toContain('snoozed');
    for (const outcome of OUTCOME_BUTTONS) expect(CONTACT_OUTCOMES).toContain(outcome);
  });
});

describe('todayHref with the stats window', () => {
  it('puts ?stats= in the link only when given', () => {
    expect(todayHref()).toBe('/today');
    expect(todayHref({ stats: 90 })).toBe('/today?stats=90');
    // The 30/90 switch names the window explicitly (the page then opens "What worked").
    expect(todayHref({ stats: 30 })).toBe('/today?stats=30');
    expect(todayHref({ stats: null })).toBe('/today');
    expect(todayHref({ all: true, hidden: true, stats: 90 })).toBe('/today?all=1&hidden=1&stats=90');
  });
});

describe('message buttons', () => {
  it('passes the Dutch message and both links to the client as plain strings', () => {
    const links = messageLinks(task)!;
    const message = buildContactMessage(task);
    expect(links.subject).toBe(message.subject);
    expect(links.body).toBe(message.body);
    expect(links.mailto).toMatch(/^mailto:info@voorbeeld\.example\?subject=/);
    expect(links.whatsapp).toMatch(/^https:\/\/wa\.me\/31612345678\?text=/);
    expect(JSON.parse(JSON.stringify(links))).toEqual(links);
  });

  it('gives no link without an address or a clear number (Copy message is always there)', () => {
    const links = messageLinks({ ...task, email: null, phone: 'call the shop' })!;
    expect(links.mailto).toBeNull();
    expect(links.whatsapp).toBeNull();
    expect(links.body).toContain('Salon Voorbeeld');
    expect(NO_MESSAGE_ADDRESS_TEXT).toBe('No e-mail address or WhatsApp number on file: copy the message instead.');
    // a Dutch landline gives no WhatsApp button
    expect(messageLinks({ ...task, phone: '010-1234567' })!.whatsapp).toBeNull();
  });

  it('a task whose message cannot be built hides its buttons (null) instead of failing the page', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { ...task, suggested: { usual: 5 } as unknown as SuggestedOrder };
    expect(messageLinks(broken)).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    // the log line carries no customer data
    expect(JSON.stringify(log.mock.calls)).not.toContain('Salon Voorbeeld');
    log.mockRestore();
    // an emoji at the 80-character cut of the name does not break the links
    const links = messageLinks({ ...task, name: 'A'.repeat(79) + '\u{1F485}' })!;
    expect(links.mailto).toMatch(/^mailto:/);
    expect(links.whatsapp).toMatch(/^https:\/\/wa\.me\//);
  });

  it.each<MessageChannel>(['email', 'whatsapp', 'copied', 'copy_by_hand'])('hint after %s asks whether it was sent', (channel) => {
    const text = messageHintText(channel);
    expect(text).toMatch(/Sent it\?$/);
    expect(text).not.toMatch(EMOJI);
    // without the log button (no sales.contact) there is no question to answer
    expect(messageHintText(channel, false)).not.toMatch(/\?/);
    expect(messageHintText(channel, false)).toMatch(/\.$/);
    expect(messageHintText(channel, true)).toBe(text);
  });

  it('says what happened for each channel', () => {
    expect(messageHintText('email')).toMatch(/e-mail app/);
    // on a phone wa.me opens the app, not a tab
    expect(messageHintText('whatsapp')).toBe('WhatsApp should have opened with the message. Sent it?');
    expect(messageHintText('copied')).toMatch(/copied/i);
    expect(messageHintText('copy_by_hand')).toMatch(/select the message/);
  });
});

describe('New salon badge', () => {
  it('shows for a task with a new_salon reason only', () => {
    expect(isNewSalon({ reasons: [newSalon] })).toBe(true);
    expect(isNewSalon({ reasons: [reorder] })).toBe(false);
    expect(isNewSalon({ reasons: [] })).toBe(false);
    expect(REASON_LABELS.new_salon).toBe('New salon');
  });
});

describe('"What worked" table', () => {
  it('labels outcomes, reasons and people', () => {
    expect(workedRowLabel('outcome', 'messaged')).toBe('Sent a message');
    expect(workedRowLabel('outcome', 'called')).toBe('Talked');
    for (const kind of REASON_KINDS) expect(workedRowLabel('reason', kind)).toBe(REASON_LABELS[kind]);
    expect(workedRowLabel('reason', 'none')).toBe('No reason saved');
    expect(workedRowLabel('reason', 'future_kind')).toBe('future_kind');
    expect(workedRowLabel('person', 'devtest')).toBe('devtest');
    expect(workedRowLabel('person', '')).toBe('Unknown');
    expect(workedRowLabel('person', '  ')).toBe('Unknown');
  });

  it('rounds the share and never goes over 100% or divides by zero', () => {
    expect(workedPercent(0, 0)).toBe(0);
    expect(workedPercent(1, 3)).toBe(33);
    expect(workedPercent(2, 3)).toBe(67);
    expect(workedPercent(5, 4)).toBe(100);
    expect(workedPercent(-1, 4)).toBe(0);
  });

  it('sums the outcomes for the closed line; calls logged as Ordered are counted but not in the share', () => {
    expect(workedSummaryText({ byOutcome: [] }, 30)).toBe('No calls or messages in the last 30 days');
    expect(workedSummaryText({ byOutcome: [] }, 90)).toBe('No calls or messages in the last 90 days');
    expect(workedSummaryText({ byOutcome: [{ key: 'called', calls: 1, ordered: 0 }] }, 30)).toBe('1 call or message, 0 of 1 ordered later (0%)');
    expect(
      workedSummaryText(
        {
          byOutcome: [
            { key: 'called', calls: 8, ordered: 3 },
            { key: 'messaged', calls: 4, ordered: 1 },
            { key: 'ordered', calls: 5, ordered: 5 },
          ],
        },
        30,
      ),
    ).toBe('17 calls and messages, 4 of 12 ordered later (33%)');
    expect(workedSummaryText({ byOutcome: [{ key: 'ordered', calls: 2, ordered: 2 }] }, 30)).toBe('2 calls and messages, all logged as Ordered');
  });
});
