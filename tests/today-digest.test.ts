import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NextRequest } from 'next/server';
import type { TodayReason, TodayTask } from '@/lib/today-logic';

const mocks = vi.hoisted(() => ({ getTodayTasks: vi.fn() }));
vi.mock('@/lib/today', () => ({ getTodayTasks: mocks.getTodayTasks }));

import { GET } from '@/app/api/today/digest/route';
import { middleware } from '@/middleware';
import {
  buildDigest,
  DIGEST_NOT_CONFIGURED_TEXT,
  DIGEST_RULES,
  DIGEST_SECRET_HEADER,
  digestDateText,
  digestOrigin,
  digestSecret,
  digestSecretMatches,
  digestValue,
  escapeHtml,
} from '@/lib/today-digest';

const SECRET = 'test-digest-secret-0123456789';
const TODAY = '2026-12-08';

type DigestTask = Pick<TodayTask, 'name' | 'code' | 'href' | 'reasons' | 'score'>;

const reorder = (daysPastUsual = 12): TodayReason => ({
  kind: 'reorder',
  value: 300,
  status: 'due',
  daysSinceLast: 45 + daysPastUsual,
  usualGapDays: 45,
  daysPastUsual,
  chance: 1,
  orders: 6,
});
const stopped = (family: string): TodayReason => ({ kind: 'stopped_family', value: 50, family, lastBought: '2026-10-03', yearRevenue: 750 });
const runningLow = (product: string): TodayReason => ({
  kind: 'running_low',
  value: 20,
  productId: 1,
  product,
  family: 'FAMILY',
  usualGapDays: 35,
  lastBought: '2026-10-06',
  daysSinceBought: 63,
  typicalQuantity: 6,
  yearRevenue: 400,
});
const unpaid: TodayReason = {
  kind: 'unpaid',
  value: 160,
  overdueAmount: 640,
  overdueInvoices: 1,
  overdueOtherInvoices: 0,
  otherCurrencies: [],
  reminders: 3,
  needsCall: true,
};

const task = (n: number, over: Partial<DigestTask> = {}): DigestTask => ({
  name: `Salon Test ${n}`,
  code: `DEV${1000 + n}`,
  href: `/customers/DEV${1000 + n}`,
  reasons: [reorder()],
  score: 1000 - n * 10,
  ...over,
});

const digestRequest = (headers: Record<string, string> = {}, url = 'http://crm.test/api/today/digest') =>
  new NextRequest(url, { headers: { host: 'crm.test', ...headers } });

const NO_EMOJI = /[\p{Extended_Pictographic}\u{FE0F}]/u;

beforeEach(() => {
  vi.stubEnv('REMINDER_WEBHOOK_SECRET', SECRET);
  vi.stubEnv('CRM_PUBLIC_URL', 'https://crm.example.test/');
  mocks.getTodayTasks.mockReset().mockResolvedValue({
    today: TODAY,
    salesAvailable: true,
    contactsAvailable: true,
    tasks: [task(1), task(2)],
    totalScore: 1970,
    hiddenCount: 0,
    hidden: [],
    stats: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------------------------
// Route auth
// ---------------------------------------------------------------------------------------------

describe('GET /api/today/digest: auth', () => {
  it('answers 401 without the X-Digest-Secret header, and reads nothing', async () => {
    const response = await GET(digestRequest());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.getTodayTasks).not.toHaveBeenCalled();
  });

  it('answers 401 for a wrong secret (also a prefix, a longer value and another case)', async () => {
    for (const wrong of ['nope', SECRET.slice(0, -1), `${SECRET}x`, SECRET.toUpperCase(), ' ']) {
      const response = await GET(digestRequest({ 'X-Digest-Secret': wrong }));
      expect(response.status, wrong).toBe(401);
    }
    expect(mocks.getTodayTasks).not.toHaveBeenCalled();
  });

  it('does not take the secret from another header or from the query string', async () => {
    expect((await GET(digestRequest({ Authorization: `Bearer ${SECRET}` }))).status).toBe(401);
    expect((await GET(digestRequest({ 'X-CRM-Token': SECRET }))).status).toBe(401);
    expect((await GET(digestRequest({}, `http://crm.test/api/today/digest?secret=${SECRET}`))).status).toBe(401);
  });

  it('answers 503 when REMINDER_WEBHOOK_SECRET is missing, short or the placeholder (even with a header)', async () => {
    for (const value of ['', '   ', 'short-secret', 'change-this-same-as-n8n']) {
      vi.stubEnv('REMINDER_WEBHOOK_SECRET', value);
      const response = await GET(digestRequest({ 'X-Digest-Secret': value || 'anything-long-enough-123' }));
      expect(response.status, value).toBe(503);
      expect(await response.json()).toEqual({ error: DIGEST_NOT_CONFIGURED_TEXT });
    }
    vi.stubEnv('REMINDER_WEBHOOK_SECRET', undefined);
    expect((await GET(digestRequest({ 'X-Digest-Secret': SECRET }))).status).toBe(503);
    expect(mocks.getTodayTasks).not.toHaveBeenCalled();
  });

  it('answers 200 with the right secret (header name in any case, value trimmed like the env)', async () => {
    vi.stubEnv('REMINDER_WEBHOOK_SECRET', ` ${SECRET}\n`);
    const response = await GET(digestRequest({ 'x-digest-secret': SECRET }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(['atRisk', 'count', 'date', 'text', 'top']);
    expect(body).toMatchObject({ count: 2, atRisk: 1970 });
    expect(body.top[0]).toEqual({
      name: 'Salon Test 1',
      code: 'DEV1001',
      reasons: ['12 days past their usual reorder time'],
      value: 990,
      href: 'https://crm.example.test/customers/DEV1001',
    });
    // The light path: no stats, no suggested orders.
    expect(mocks.getTodayTasks).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), {
      withStats: false,
      withSuggestions: false,
    });
  });

  it('answers 500 with a reference (no details) when the database fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.getTodayTasks.mockRejectedValue(new Error('connection refused to db-host:5432'));
    const response = await GET(digestRequest({ 'X-Digest-Secret': SECRET }));
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toMatch(/^Could not load the Today list \(ref [0-9a-f]{8}\)$/);
    expect(JSON.stringify(body)).not.toContain('db-host');
    spy.mockRestore();
  });

  it('without the sales tables the digest is empty (count 0, so n8n sends nothing)', async () => {
    mocks.getTodayTasks.mockResolvedValue({ today: TODAY, salesAvailable: false, contactsAvailable: true, tasks: [], totalScore: 0, hiddenCount: 0, hidden: [], stats: null });
    const body = await (await GET(digestRequest({ 'X-Digest-Secret': SECRET }))).json();
    expect(body).toMatchObject({ count: 0, atRisk: 0, top: [] });
  });
});

describe('digestSecret / digestSecretMatches', () => {
  it('fails closed on a missing, short or placeholder secret', () => {
    expect(digestSecret(null)).toBe('');
    expect(digestSecret('')).toBe('');
    expect(digestSecret('x'.repeat(DIGEST_RULES.minSecretLength - 1))).toBe('');
    expect(digestSecret('Change-This-same-as-n8n')).toBe('');
    expect(digestSecret(`  ${SECRET}  `)).toBe(SECRET);
  });

  it('matches only the exact value; an empty side never matches', () => {
    expect(digestSecretMatches(SECRET, SECRET)).toBe(true);
    expect(digestSecretMatches(` ${SECRET} `, SECRET)).toBe(true);
    expect(digestSecretMatches(null, SECRET)).toBe(false);
    expect(digestSecretMatches('', '')).toBe(false);
    expect(digestSecretMatches(SECRET, '')).toBe(false);
    expect(digestSecretMatches(`${SECRET}0`, SECRET)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Middleware: only this exact GET path skips the session
// ---------------------------------------------------------------------------------------------

describe('middleware and /api/today/digest', () => {
  const run = (method: string, path: string) =>
    middleware(new NextRequest(`http://crm.test${path}`, { method, headers: { host: 'crm.test' } }));

  it('lets GET /api/today/digest through without a session (the route checks the secret)', async () => {
    const response = await run('GET', '/api/today/digest');
    expect(response.headers.get('x-middleware-next')).toBe('1');
    expect(response.status).toBe(200);
  });

  it('still needs a session for other methods, sub-paths and neighbours', async () => {
    for (const [method, path] of [
      ['POST', '/api/today/digest'],
      ['DELETE', '/api/today/digest'],
      ['GET', '/api/today/digest/x'],
      ['GET', '/api/today'],
      ['GET', '/api/today/digests'],
      ['GET', '/api/customers'],
    ] as const) {
      const response = await run(method, path);
      expect(response.headers.get('x-middleware-next'), `${method} ${path}`).toBeNull();
      expect([401, 403], `${method} ${path}`).toContain(response.status);
    }
  });

  it('pages still redirect to /login without a session', async () => {
    const response = await run('GET', '/today');
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/login');
  });
});

// ---------------------------------------------------------------------------------------------
// The digest text
// ---------------------------------------------------------------------------------------------

describe('buildDigest', () => {
  const origin = 'https://crm.example.test';

  it('ranks like the list, keeps the top 5 and says how many more', () => {
    const tasks = Array.from({ length: 8 }, (_, i) => task(i + 1));
    const digest = buildDigest({ today: TODAY, tasks, totalScore: 7640.004 }, origin);
    expect(digest.date).toBe(TODAY);
    expect(digest.count).toBe(8);
    expect(digest.atRisk).toBe(7640);
    expect(digest.top.map((t) => t.code)).toEqual(['DEV1001', 'DEV1002', 'DEV1003', 'DEV1004', 'DEV1005']);
    const lines = digest.text.split('\n');
    expect(lines[0]).toBe('<b>Today: 8 salons to call, EUR 7.640 at risk</b>');
    expect(lines[1]).toBe('Tuesday 8 December');
    expect(digest.text).toContain('1. <b><a href="https://crm.example.test/customers/DEV1001">Salon Test 1</a></b> (DEV1001), EUR 990');
    expect(digest.text).toContain('- 12 days past their usual reorder time');
    expect(digest.text).toContain('And 3 more salons.');
    expect(lines.at(-1)).toBe(`<a href="https://crm.example.test/today">Open today's list</a>`);
    expect(digest.text).not.toContain('Salon Test 6');
  });

  it('escapes & < > " in every value (names, codes, reasons with product names, links)', () => {
    const digest = buildDigest(
      {
        today: TODAY,
        tasks: [
          task(1, {
            name: 'Kapsalon <b>Tom</b> & "Co"',
            code: 'A&B<1>',
            href: '/customers/a%26b%22%3C',
            reasons: [runningLow('MOOD <CREAM> 8/43 & more'), stopped('FAM "X" & <Y>')],
          }),
        ],
        totalScore: 40,
      },
      origin,
    );
    const text = digest.text;
    expect(text).toContain('Kapsalon &lt;b&gt;Tom&lt;/b&gt; &amp; &quot;Co&quot;');
    expect(text).toContain('(A&amp;B&lt;1&gt;)');
    expect(text).toContain('Probably running low on MOOD &lt;CREAM&gt; 8/43 &amp; more');
    expect(text).toContain('Stopped buying FAM &quot;X&quot; &amp; &lt;Y&gt;');
    // Outside our own <b>/<a> tags no raw < > & is left.
    const stripped = text.replace(/<\/?b>/g, '').replace(/<a href="[^"<>]*">/g, '').replace(/<\/a>/g, '');
    expect(stripped).not.toMatch(/[<>]/);
    expect(stripped.replace(/&(amp|lt|gt|quot);/g, '')).not.toContain('&');
    // The JSON keeps the plain (unescaped) values.
    expect(digest.top[0].name).toBe('Kapsalon <b>Tom</b> & "Co"');
    expect(digest.top[0].reasons[0]).toContain('MOOD <CREAM> 8/43 & more');
  });

  it('never carries an emoji or U+FE0F, whatever the data holds', () => {
    const digest = buildDigest(
      {
        today: TODAY,
        tasks: [task(1, { name: 'Salon \u2764\uFE0F Rosa \u{1F487}\u200D\u2640\uFE0F', code: 'DEV\u{1F1F3}\u{1F1F1}1', reasons: [runningLow('CREAM \u2728 8/43')] })],
        totalScore: 20,
      },
      origin,
    );
    expect(digest.text).not.toMatch(NO_EMOJI);
    expect(JSON.stringify(digest.top)).not.toMatch(NO_EMOJI);
    expect(digest.top[0].name).toBe('Salon Rosa');
    expect(digest.top[0].code).toBe('DEV 1');
  });

  it('shows at most 3 reasons per salon in the text (all of them in the JSON)', () => {
    const reasons = [reorder(), runningLow('P1'), runningLow('P2'), stopped('F1'), unpaid];
    const digest = buildDigest({ today: TODAY, tasks: [task(1, { reasons })], totalScore: 1 }, origin);
    expect(digest.top[0].reasons).toHaveLength(5);
    const reasonLines = digest.text.split('\n').filter((l) => l.startsWith('- '));
    expect(reasonLines).toHaveLength(4);
    expect(reasonLines.at(-1)).toBe('- 2 more reasons');
    expect(digest.text).not.toContain('overdue');
  });

  it('without CRM_PUBLIC_URL: relative hrefs in the JSON and no links in the text', () => {
    const digest = buildDigest({ today: TODAY, tasks: [task(1), task(2, { href: null })], totalScore: 1 }, null);
    expect(digest.top.map((t) => t.href)).toEqual(['/customers/DEV1001', null]);
    expect(digest.text).not.toContain('<a ');
    expect(digest.text).toContain('1. <b>Salon Test 1</b> (DEV1001)');
    expect(digest.text.split('\n').at(-1)).toBe('Open Today in the CRM.');
  });

  it('a salon without code or page still reads well', () => {
    const digest = buildDigest({ today: TODAY, tasks: [task(1, { code: null, href: null, name: '' })], totalScore: 5 }, origin);
    expect(digest.top[0]).toMatchObject({ name: 'Unnamed salon', code: null, href: null });
    expect(digest.text).toContain('1. <b>Unnamed salon</b>, EUR 990');
    expect(digest.text).not.toContain('And ');
  });

  it('an empty list says so (n8n does not send it: count 0)', () => {
    const digest = buildDigest({ today: TODAY, tasks: [], totalScore: 0 }, origin);
    expect(digest).toEqual({ date: TODAY, count: 0, atRisk: 0, top: [], text: '<b>Today: nobody to call</b>\nTuesday 8 December' });
  });

  it('stays well under the Telegram limit of 4096 characters in the worst case', () => {
    const long = 'X'.repeat(500);
    const reasons = Array.from({ length: 6 }, () => runningLow(long));
    const tasks = Array.from({ length: 30 }, (_, i) => task(i, { name: long, code: long, reasons }));
    const digest = buildDigest({ today: TODAY, tasks, totalScore: 1e7 }, origin);
    // Telegram counts the text after entity parsing: tags removed, entities as one character.
    const visible = digest.text.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot);/g, '_');
    expect(visible.length).toBeLessThan(3500);
  });
});

describe('digest helpers', () => {
  it('escapeHtml', () => {
    expect(escapeHtml('a & b < c > d "e"')).toBe('a &amp; b &lt; c &gt; d &quot;e&quot;');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml('&amp;')).toBe('&amp;amp;');
  });

  it('digestValue cleans lines and drops emoji', () => {
    expect(digestValue('  two\nlines\u2028here ', 80)).toBe('two lines here');
    expect(digestValue('ok \u{1F600}\uFE0F', 80)).toBe('ok');
    expect(digestValue('abcdef', 3)).toBe('abc');
    expect(digestValue(null, 10)).toBe('');
  });

  it('digestOrigin takes only an http(s) origin from CRM_PUBLIC_URL', () => {
    expect(digestOrigin('https://crm.example.test/')).toBe('https://crm.example.test');
    expect(digestOrigin(' https://crm.example.test/some/path?x=1 ')).toBe('https://crm.example.test');
    expect(digestOrigin('http://localhost:3100')).toBe('http://localhost:3100');
    expect(digestOrigin('')).toBeNull();
    expect(digestOrigin(null)).toBeNull();
    expect(digestOrigin('crm.example.test')).toBeNull();
    expect(digestOrigin('javascript:alert(1)')).toBeNull();
    expect(digestOrigin('https://user:pw@crm.example.test')).toBeNull();
  });

  it('digestDateText', () => {
    expect(digestDateText('2026-12-08')).toBe('Tuesday 8 December');
    expect(digestDateText('2027-01-01')).toBe('Friday 1 January');
    expect(digestDateText('nonsense')).toBe('nonsense');
  });
});

// ---------------------------------------------------------------------------------------------
// The n8n flow file (not deployed: this only checks the export in the repo)
// ---------------------------------------------------------------------------------------------

describe('n8n json/today/Today Digest v1.json', () => {
  type FlowNode = { name: string; type: string; parameters: Record<string, unknown>; credentials?: unknown };
  type Flow = { name: string; active?: boolean; nodes: FlowNode[]; connections: Record<string, { main: Array<Array<{ node: string }>> }>; settings: Record<string, unknown> };
  const read = (file: string) => readFileSync(fileURLToPath(new URL(`../n8n json/${file}`, import.meta.url)), 'utf8');
  const raw = read('today/Today Digest v1.json');
  const flow = JSON.parse(raw) as Flow;
  const node = (type: string) => {
    const found = flow.nodes.filter((n) => n.type === type);
    expect(found, type).toHaveLength(1);
    return found[0];
  };

  it('parses, is inactive, has no emoji or U+FE0F, and uses the shared error workflow', () => {
    expect(flow.name).toBe('Today Digest v1');
    expect(flow.active).toBe(false);
    expect(raw).not.toMatch(NO_EMOJI);
    expect(flow.settings).toMatchObject({ errorWorkflow: 'tlq1t5NfS1VcowDT', timezone: 'Europe/Amsterdam', executionOrder: 'v1' });
  });

  it('runs weekdays at 08:30, sends the secret header, and only posts when count > 0', () => {
    const schedule = node('n8n-nodes-base.scheduleTrigger');
    expect(JSON.stringify(schedule.parameters)).toContain('"expression":"0 30 8 * * 1-5"');

    const http = node('n8n-nodes-base.httpRequest');
    expect(http.parameters).toMatchObject({ method: 'GET', sendHeaders: true });
    expect(String(http.parameters.url)).toContain('/api/today/digest');
    expect(String(http.parameters.url)).toContain('$env.CRM_PUBLIC_URL');
    const headers = (http.parameters.headerParameters as { parameters: Array<{ name: string; value: string }> }).parameters;
    const secret = headers.find((h) => h.name.toLowerCase() === DIGEST_SECRET_HEADER);
    expect(secret?.value).toBe('={{ $env.REMINDER_WEBHOOK_SECRET }}');

    const check = node('n8n-nodes-base.if');
    const condition = JSON.stringify(check.parameters);
    expect(condition).toContain('$json.count');
    expect(condition).toContain('"operation":"gt"');

    const telegram = node('n8n-nodes-base.telegram');
    expect(flow.connections[schedule.name].main[0][0].node).toBe(http.name);
    expect(flow.connections[http.name].main[0][0].node).toBe(check.name);
    expect(flow.connections[check.name].main[0][0].node).toBe(telegram.name);
    expect(flow.connections[check.name].main[1] ?? []).toEqual([]);
  });

  it('posts with the same Telegram credential and admin chat as the live main flow (phase4), as HTML, not escaped again', () => {
    const main = JSON.parse(read('phase4/Invoice - Email First + Paid Upfront + v45 Sales Lines.json')) as Flow;
    const adminNodes = main.nodes.filter((n) => n.type === 'n8n-nodes-base.telegram' && n.parameters.chatId === '={{ $env.ADMIN_CHAT_ID }}');
    expect(adminNodes.length).toBeGreaterThan(0);
    const telegram = node('n8n-nodes-base.telegram');
    expect(telegram.credentials).toEqual(adminNodes[0].credentials);
    expect(telegram.parameters.chatId).toBe('={{ $env.ADMIN_CHAT_ID }}');
    expect(telegram.parameters.additionalFields).toMatchObject({ parse_mode: 'HTML', appendAttribution: false });
    expect(String(telegram.parameters.text)).toContain('$json.text');
    expect(String(telegram.parameters.text)).not.toContain('&amp;');
  });
});
