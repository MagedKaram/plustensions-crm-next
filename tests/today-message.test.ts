// Contact by message (lib/today-message.ts): phone normalisation for WhatsApp, the e-mail address, the Dutch
// message built from a task, and the mailto: / wa.me links.

import { describe, expect, it } from 'vitest';
import {
  MESSAGE_SIGNATURE,
  MESSAGE_SUBJECTS,
  buildContactMessage,
  cleanText,
  contactLinks,
  dutchDay,
  firstEmail,
  mailtoHref,
  mainSalesReason,
  orderLines,
  whatsAppHref,
  whatsAppNumber,
} from '@/lib/today-message';
import type { SuggestedOrder, SuggestedProduct, TodayReason } from '@/lib/today-logic';

const product = (name: string, typicalQuantity: number | null, extra: Partial<SuggestedProduct> = {}): SuggestedProduct => ({
  productId: null,
  name,
  family: 'F',
  times: 3,
  outOf: 6,
  typicalQuantity,
  lastBought: '2026-11-01',
  needsReview: false,
  ...extra,
});
const suggested = (usual: SuggestedProduct[]): SuggestedOrder => ({ usual, stopped: [], tryFamilies: [] });

const reorder: TodayReason = { kind: 'reorder', value: 100, status: 'due', daysSinceLast: 50, usualGapDays: 30, daysPastUsual: 20, chance: 1, orders: 5 };
const unpaid: TodayReason = {
  kind: 'unpaid',
  value: 100,
  overdueAmount: 400,
  overdueInvoices: 1,
  overdueOtherInvoices: 0,
  otherCurrencies: [],
  reminders: 3,
  needsCall: true,
};
const newSalon: TodayReason = { kind: 'new_salon', value: 252, firstOrder: '2026-11-03', firstAmount: 420, daysSinceFirst: 35 };
const runningLow: TodayReason = {
  kind: 'running_low',
  value: 20,
  productId: 7,
  product: 'MOOD COLOR CREAM 8/43',
  family: 'MOOD COLOR CREAM',
  usualGapDays: 35,
  lastBought: '2026-10-06',
  daysSinceBought: 63,
  typicalQuantity: 6,
  yearRevenue: 300,
};

/** Words that would mention money owed; never in a sales message. */
const DEBT = /factuur|betal|openstaand|achterstal|schuld|herinnering|aanmaning|bedrag|EUR|\u20ac/i;

describe('WhatsApp number', () => {
  it.each([
    ['+31 6 1234 5678', '31612345678'],
    ['+31612345678', '31612345678'],
    ['0031 6 12345678', '31612345678'],
    ['06-12345678', '31612345678'],
    ['06 12 34 56 78', '31612345678'],
    ['(06) 1234 5678', '31612345678'],
    ['+31 (0)6 1234 5678', '31612345678'],
    ['0031 (0)6 1234 5678', '31612345678'],
    ['+310612345678', '31612345678'],
    ['+32 470 12 34 56', '32470123456'],
    ['0032 470 12 34 56', '32470123456'],
    ['+49 151 23456789', '4915123456789'],
    // the bracketed trunk 0 after any country code is dropped
    ['+32 (0)470 123456', '32470123456'],
    ['+49 (0)151 12345678', '4915112345678'],
    ['+44 (0)7700 900123', '447700900123'],
    ['0049 (0) 151 12345678', '4915112345678'],
    // two numbers in one field: the first one that is a WhatsApp number
    ['06-12345678 / 010-1234567', '31612345678'],
    ['010-1234567 / 06-12345678', '31612345678'],
    ['020 1234567; +32 470 12 34 56', '32470123456'],
    ['010 1234567 of 06 12345678', '31612345678'],
  ])('%s -> %s', (input, expected) => {
    expect(whatsAppNumber(input)).toBe(expected);
  });

  it.each([
    [null],
    [undefined],
    [''],
    ['   '],
    ['612345678'], // no 0 and no country code: unclear
    ['06-1234567'], // a digit short
    ['06-123456789'], // a digit too many
    ['+31 6 1234 56789'],
    ['tel: 06 12345678'],
    // Dutch landlines: rarely on WhatsApp
    ['020 123 4567'],
    ['0201234567'],
    ['010-1234567'],
    ['+31 10 123 4567'],
    ['+31 (0)10 123 4567'],
    ['0031 20 1234567'],
    // a national number that is not a Dutch mobile may be foreign (a Belgian mobile saved without +32)
    ['0475 12 34 56'],
    ['0470123456'],
    ['020 1234567 / 010 7654321'], // two landlines
    ['06 12345678 ext 2'],
    ['+0 123 456 789'],
    ['+1 23'],
    ['++31612345678'],
    ['00'],
    ['0'],
  ])('%s -> no link', (input) => {
    expect(whatsAppNumber(input as string | null | undefined)).toBeNull();
  });
});

describe('e-mail address', () => {
  it('takes the first valid address of the field', () => {
    expect(firstEmail('info@salon-test.example')).toBe('info@salon-test.example');
    expect(firstEmail('  Info.Salon+orders@Salon-Test.example ')).toBe('Info.Salon+orders@Salon-Test.example');
    expect(firstEmail('not an address; info@salon-test.example, boss@salon-test.example')).toBe('info@salon-test.example');
    expect(firstEmail('<info@salon-test.example>')).toBe('info@salon-test.example');
  });

  it('refuses what is not one clear address or would break the link', () => {
    for (const bad of [null, undefined, '', 'info', 'info@', '@salon.example', 'info@salon', 'a@b@c.example', 'x?subject=hi@salon.example', 'x&cc=evil@salon.example', 'in fo@salon.example?', 'info@-salon.example', 'x%41@salon.example']) {
      expect(firstEmail(bad as string | null | undefined), String(bad)).toBeNull();
    }
  });
});

describe('the message', () => {
  it('sales: greeting, one sentence for the main reason, the usual order, the question, the signature', () => {
    const message = buildContactMessage({
      name: 'Salon Test',
      reasons: [reorder],
      suggested: suggested([product('MOOD COLOR CREAM 8/43', 6), product('MOOD SHAMPOO 1000ML', 1.5), product('OXY 6%', null)]),
    });
    expect(message).toEqual({
      kind: 'sales',
      subject: 'Tijd voor een nieuwe bestelling?',
      body: [
        'Beste Salon Test,',
        '',
        'Het is alweer een tijdje geleden dat u voor het laatst bij ons bestelde. Misschien is het tijd om uw voorraad aan te vullen.',
        '',
        'Uw gebruikelijke bestelling:',
        '- 6x MOOD COLOR CREAM 8/43',
        '- 1,5x MOOD SHAMPOO 1000ML',
        '- OXY 6%',
        '',
        'Zal ik dit voor u klaarzetten?',
        '',
        'Met vriendelijke groet,',
        'Plus Tensions',
      ].join('\n'),
    });
  });

  it('never mentions money owed in a sales message, even when the salon also has unpaid invoices', () => {
    const message = buildContactMessage({ name: 'Salon Test', reasons: [unpaid, reorder], suggested: suggested([product('A', 2)]) });
    expect(message.kind).toBe('sales');
    expect(message.subject).toBe(MESSAGE_SUBJECTS.sales);
    expect(message.body).not.toMatch(DEBT);
    for (const reason of [reorder, newSalon, runningLow]) {
      const body = buildContactMessage({ name: 'Salon Test', reasons: [reason, unpaid], suggested: suggested([]) }).body;
      expect(body).not.toMatch(DEBT);
    }
  });

  it('unpaid as the only reason: a short, polite payment line and no order', () => {
    const message = buildContactMessage({ name: 'Salon Test', reasons: [unpaid], suggested: suggested([product('A', 2)]) });
    expect(message.kind).toBe('payment');
    expect(message.subject).toBe('Openstaande factuur');
    expect(message.body).toContain('staat er nog een factuur van u open');
    expect(message.body).not.toContain('- 2x A');
    expect(message.body).not.toContain('klaarzetten');
    expect(message.body.endsWith(MESSAGE_SIGNATURE)).toBe(true);
    expect(message.body.split('\n').length).toBeLessThanOrEqual(6);
  });

  it('new salon: its own subject and wording', () => {
    const message = buildContactMessage({ name: 'Salon Nieuw', reasons: [newSalon], suggested: suggested([product('A', 2)]) });
    expect(message.subject).toBe('Hoe bevalt uw eerste bestelling?');
    expect(message.body).toContain('Op 3 november plaatste u uw eerste bestelling bij ons.');
    expect(message.body).toContain('Uw eerste bestelling:\n- 2x A');
    const none = buildContactMessage({ name: 'Salon Nieuw', reasons: [newSalon], suggested: suggested([]) });
    expect(none.body).toContain('Of zal ik een nieuwe bestelling voor u klaarzetten?');
  });

  it('the main reason: promise, new salon, running low, reorder, stopped family, smaller orders (never unpaid)', () => {
    const promised: TodayReason = { kind: 'promised', value: 1, promisedOn: '2026-12-01' };
    const stopped: TodayReason = { kind: 'stopped_family', value: 1, family: 'MOOD COLOR CREAM', lastBought: '2026-09-01', yearRevenue: 100 };
    const shrinking: TodayReason = { kind: 'shrinking', value: 1, recentMean: 100, usualMedian: 300 };
    expect(mainSalesReason([unpaid, reorder, runningLow])).toBe(runningLow);
    expect(mainSalesReason([reorder, promised])).toBe(promised);
    expect(mainSalesReason([unpaid])).toBeNull();
    const text = (reason: TodayReason) => buildContactMessage({ name: 'S', reasons: [reason], suggested: suggested([]) }).body.split('\n')[2];
    expect(text(promised)).toBe('Op 1 december gaf u aan dat u een nieuwe bestelling wilde plaatsen. Ik help u daar graag mee.');
    expect(text(runningLow)).toBe('Uw voorraad MOOD COLOR CREAM 8/43 is waarschijnlijk bijna op.');
    expect(text(stopped)).toBe('Ik zag dat u MOOD COLOR CREAM al een tijdje niet meer heeft besteld.');
    expect(text(shrinking)).toBe('Ik wilde even nagaan of u nog alles op voorraad heeft.');
    // the "smaller orders" sentence does not tell the salon it orders less
    expect(text(shrinking)).not.toMatch(/minder|kleiner/);
    const noReason = buildContactMessage({ name: 'S', reasons: [], suggested: suggested([]) });
    expect(noReason.kind).toBe('sales');
    expect(noReason.body).toContain('Ik wilde even horen hoe het gaat');
  });

  it('order lines: running low first as suggested, unchecked names left out, at most 6', () => {
    const lines = orderLines(
      suggested([
        product('LOW', 6, { runningLow: true }),
        product('UNCHECKED', 2, { needsReview: true }),
        ...['B', 'C', 'D', 'E', 'F', 'G'].map((n) => product(n, 1)),
      ]),
    );
    expect(lines).toEqual(['- 6x LOW', '- 1x B', '- 1x C', '- 1x D', '- 1x E', '- 1x F']);
    expect(orderLines(null)).toEqual([]);
    expect(orderLines(suggested([product('X', 0), product('Y', Number.NaN)]))).toEqual(['- X', '- Y']);
  });

  it('a name or product with line breaks or control characters cannot add lines to the message', () => {
    const message = buildContactMessage({
      name: 'Salon\nTest\r\n\u0007Evil\u2028Line   ',
      reasons: [reorder],
      suggested: suggested([product('A\nB', 2), product('  ', 2)]),
    });
    expect(message.body.split('\n').slice(0, 1)).toEqual(['Beste Salon Test Evil Line,']);
    expect(message.body).toContain('- 2x A B\n\nZal ik');
    expect(cleanText('x'.repeat(200))).toHaveLength(80);
    expect(cleanText('ab\u{1F485}cd', 3)).toBe('ab\u{1F485}');
    expect(cleanText(null)).toBe('');
    expect(buildContactMessage({ name: ' \n ', reasons: [reorder], suggested: suggested([]) }).body.startsWith('Beste klant,\n')).toBe(true);
  });

  it('an emoji (or any character outside the BMP) at the cut is never split, so the links never throw', () => {
    const nail = '\u{1F485}';
    expect(cleanText('A'.repeat(79) + nail + 'B')).toBe('A'.repeat(79) + nail);
    expect(Array.from(cleanText(nail.repeat(100)))).toHaveLength(80);
    // a lone surrogate in the input becomes U+FFFD
    expect(cleanText('Salon \uD83D end')).toBe('Salon \uFFFD end');
    expect(cleanText('Salon \uDC85 end')).toBe('Salon \uFFFD end');
    const long = (letter: string) => letter.repeat(79) + nail;
    const links = contactLinks({
      name: long('A'),
      reasons: [{ ...runningLow, product: long('B') }],
      suggested: suggested([product(long('B'), 2), product(long('C'), 1)]),
      email: 'info@example.nl',
      phone: '0612345678',
    });
    expect(links.mailto).toMatch(/^mailto:info@example\.nl\?subject=/);
    expect(links.whatsapp).toMatch(/^https:\/\/wa\.me\/31612345678\?text=/);
    expect(decodeURIComponent(links.whatsapp!.split('?text=')[1])).toBe(links.message.body);
    expect(links.message.body).toContain('Beste ' + long('A') + ',');
  });

  it('Dutch dates', () => {
    expect(dutchDay('2026-11-03')).toBe('3 november');
    expect(dutchDay('2026-03-31')).toBe('31 maart');
    expect(dutchDay('not a day')).toBe('not a day');
  });
});

describe('links', () => {
  const message = { subject: 'Tijd voor een nieuwe bestelling?', body: 'Beste Salon & Co,\n\n- 2x A#1 100%?\n\nGroet' };

  it('mailto: address, subject and body encoded, line breaks as CRLF', () => {
    const href = mailtoHref('info+orders@salon-test.example', message)!;
    expect(href).toBe(
      'mailto:info%2Borders@salon-test.example?subject=Tijd%20voor%20een%20nieuwe%20bestelling%3F&body=' +
        'Beste%20Salon%20%26%20Co%2C%0D%0A%0D%0A-%202x%20A%231%20100%25%3F%0D%0A%0D%0AGroet',
    );
    // nothing in the text can start a new header or parameter
    expect(decodeURIComponent(href.split('&body=')[1])).toBe(message.body.replace(/\n/g, '\r\n'));
    expect(href.split('?')).toHaveLength(2);
    expect(href.match(/&/g)).toHaveLength(1);
    expect(mailtoHref('not an address', message)).toBeNull();
    expect(mailtoHref(null, message)).toBeNull();
  });

  it('wa.me: the normalised number and the encoded text', () => {
    expect(whatsAppHref('06-12345678', message)).toBe(
      'https://wa.me/31612345678?text=Beste%20Salon%20%26%20Co%2C%0A%0A-%202x%20A%231%20100%25%3F%0A%0AGroet',
    );
    expect(whatsAppHref('612345678', message)).toBeNull();
    expect(whatsAppHref(null, message)).toBeNull();
  });

  it('contactLinks: the message and both links of a task, null when there is no address or number', () => {
    const task = { name: 'Salon Test', reasons: [reorder], suggested: suggested([product('A', 2)]), email: 'info@salon-test.example', phone: null };
    const links = contactLinks(task);
    expect(links.message.subject).toBe('Tijd voor een nieuwe bestelling?');
    expect(links.mailto).toMatch(/^mailto:info@salon-test\.example\?subject=Tijd%20voor%20een%20nieuwe%20bestelling%3F&body=Beste%20Salon%20Test%2C/);
    expect(links.whatsapp).toBeNull();
    expect(contactLinks({ ...task, email: null, phone: '+31 6 1234 5678' })).toMatchObject({ mailto: null, whatsapp: expect.stringMatching(/^https:\/\/wa\.me\/31612345678\?text=/) });
  });
});
