// Who may see the Today list and log calls: the permission, the page rule, the nav item and its badge, and
// the two server actions (permission, input checks, revalidation, never throwing).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const next = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: next.revalidatePath }));

const session = vi.hoisted(() => ({ requirePermission: vi.fn() }));
vi.mock('@/lib/session-server', () => session);

const today = vi.hoisted(() => ({ logContact: vi.fn(), undoContact: vi.fn(), countTodayTasks: vi.fn() }));
vi.mock('@/lib/today', () => today);

const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => db);

vi.mock('@/lib/schema', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/schema')>()),
  invoiceOptionalColumns: vi.fn(async () => ({})),
}));

import { logContactAction, undoContactAction } from '@/app/today/actions';
import { flagParam, loggedText, todayHref, UNDO_TOO_LATE_TEXT } from '@/app/components/today/format';
import { UserFacingError } from '@/lib/errors';
import { todayIso } from '@/lib/format';
import { activeItem, bottomItems, navFor } from '@/lib/nav';
import { forgetTodayCount, getNavCounts, rememberTodayCount, TODAY_TTL_MS, TODAY_WAIT_MS, todayCountGeneration } from '@/lib/nav-counts';
import { PERMISSIONS, ROLES, can, decideAccess, pagePermission, permissionsFor, type Role } from '@/lib/permissions';
import { MESSAGED_MISSING_TEXT, TODAY_RULES } from '@/lib/today-logic';

describe('sales.contact permission (log and undo calls on the Today list)', () => {
  it('is a known permission granted to admin, operator and accountant', () => {
    expect(PERMISSIONS).toContain('sales.contact');
    expect(ROLES.filter((role) => can(role, 'sales.contact'))).toEqual(['admin', 'operator', 'accountant']);
    for (const role of ROLES) expect(permissionsFor(role)).toContain('sales.contact');
    expect(can(null, 'sales.contact')).toBe(false);
  });

  it('every role that may log a call may also see the list', () => {
    for (const role of ROLES) if (can(role, 'sales.contact')) expect(can(role, 'sales.view')).toBe(true);
  });
});

describe('/today page access', () => {
  it('needs sales.view', () => {
    expect(pagePermission('/today')).toBe('sales.view');
    expect(pagePermission('/today/anything')).toBe('sales.view');
    expect(pagePermission('/todays')).toBeNull();
  });

  it.each<[string, Role, boolean]>([
    ['/today', 'admin', true],
    ['/today', 'operator', true],
    ['/today', 'accountant', true],
    ['/%74oday', 'operator', true],
    ['/today?all=1', 'accountant', true],
  ])('GET %s as %s -> %s', (path, role, expected) => {
    expect(decideAccess('GET', path.split('?')[0], role).allow).toBe(expected);
  });

  it('a server action on /today is checked against sales.view in the middleware (the action checks sales.contact)', () => {
    expect(decideAccess('POST', '/today', 'operator', true)).toEqual({ allow: true, permission: 'sales.view' });
  });
});

describe('Today in the navigation', () => {
  it.each<Role>(['admin', 'operator', 'accountant'])('%s sees Today as the first item, with a count', (role) => {
    const first = navFor(role)[0].items[0];
    // A grey badge: a to-do count, not something wrong (red stays for overdue money).
    expect(first).toMatchObject({ href: '/today', label: 'Today', icon: 'today', count: 'today', countTone: 'neutral' });
  });

  // Changed on purpose in Today v2 (PLAN2 section 6): Today replaces "Needs a call" in the phone bottom bar for
  // admin and operator; the accountant keeps "Needs a call" (they hand invoices to the accountant there).
  it.each<[Role, string[]]>([
    ['admin', ['/', '/customers', '/today', '/reports/pnl']],
    ['operator', ['/', '/customers', '/today', '/accountant']],
    ['accountant', ['/', '/customers', '/accountant', '/reports/pnl']],
  ])('phone bottom bar of %s', (role, hrefs) => {
    const items = bottomItems(navFor(role));
    expect(items.map((i) => i.href)).toEqual(hrefs);
    const todayItem = items.find((i) => i.href === '/today');
    if (todayItem) expect(todayItem).toMatchObject({ count: 'today', countTone: 'neutral' });
  });

  it('the bottom-bar place of Today and Needs a call is kept only for their roles', () => {
    const find = (role: Role, href: string) => navFor(role).flatMap((s) => s.items).find((i) => i.href === href)!;
    expect(find('admin', '/today').bottom).toBe(3);
    expect(find('operator', '/today').bottom).toBe(3);
    expect(find('accountant', '/today').bottom).toBeUndefined();
    expect(find('accountant', '/accountant').bottom).toBe(3);
    expect(find('admin', '/accountant').bottom).toBeUndefined();
    // The sidebar is not affected: every role still sees both items.
    for (const role of ['admin', 'operator', 'accountant'] as const) {
      expect(find(role, '/today')).toBeTruthy();
      expect(find(role, '/accountant')).toBeTruthy();
    }
  });

  it('is active on /today only; Invoices stays active on /', () => {
    const sections = navFor('operator');
    expect(activeItem(sections, '/today')?.href).toBe('/today');
    expect(activeItem(sections, '/today?all=1'.split('?')[0])?.href).toBe('/today');
    expect(activeItem(sections, '/')?.href).toBe('/');
    expect(activeItem(sections, '/todays')?.href).not.toBe('/today');
  });

  it('keeps Needs a call (/accountant) in the menu as it was', () => {
    const item = navFor('admin').flatMap((s) => s.items).find((i) => i.href === '/accountant');
    expect(item).toMatchObject({ label: 'Needs a call', short: 'Calls', icon: 'phone', count: 'needsCall' });
  });
});

describe('Today count in the nav', () => {
  // The cache lives in the module: every test starts at a fresh time, far after the last one.
  let now = Date.parse('2026-12-08T09:00:00Z');
  const fresh = () => (now += 10 * 60 * 1000);

  beforeEach(() => {
    vi.clearAllMocks();
    forgetTodayCount();
    db.query.mockResolvedValue([{ overdue: '3', needs_call: '1' }]);
    today.countTodayTasks.mockResolvedValue(7);
  });

  it.each<Role>(['admin', 'operator', 'accountant'])('%s gets the number of salons to call today', async (role) => {
    const at = fresh();
    const counts = await getNavCounts(role, at);
    expect(counts.today).toBe(7);
    expect(today.countTodayTasks).toHaveBeenCalledWith(todayIso(new Date(at)));
  });

  it('is cached for 3 minutes (the page and every logged call refresh it) and per day', async () => {
    expect(TODAY_TTL_MS).toBe(3 * 60 * 1000);
    const at = fresh();
    await getNavCounts('operator', at);
    await getNavCounts('operator', at + TODAY_TTL_MS - 1000);
    expect(today.countTodayTasks).toHaveBeenCalledTimes(1);
    await getNavCounts('operator', at + TODAY_TTL_MS + 1000);
    expect(today.countTodayTasks).toHaveBeenCalledTimes(2);
  });

  it('uses the count the Today page remembered, and forgets it after a logged call', async () => {
    const at = fresh();
    const day = todayIso(new Date(at));
    rememberTodayCount(day, 4, todayCountGeneration(), at);
    expect((await getNavCounts('accountant', at + 1000)).today).toBe(4);
    expect(today.countTodayTasks).not.toHaveBeenCalled();
    // A count remembered for another day is not used.
    rememberTodayCount('2000-01-01', 9, todayCountGeneration(), at);
    expect((await getNavCounts('accountant', at + 2000)).today).toBe(7);
    forgetTodayCount();
    today.countTodayTasks.mockResolvedValue(3);
    expect((await getNavCounts('accountant', at + 3000)).today).toBe(3);
  });

  it('a page that counted before a call was logged does not put its old count back', async () => {
    const at = fresh();
    const day = todayIso(new Date(at));
    const generation = todayCountGeneration(); // the page starts its list ...
    forgetTodayCount(); // ... someone logs a call ...
    rememberTodayCount(day, 15, generation, at); // ... the page finishes with the count from before the call
    today.countTodayTasks.mockResolvedValue(14);
    expect((await getNavCounts('operator', at + 1000)).today).toBe(14);
  });

  it('a slow Today count never holds up the page: the badge is left out and filled in later', async () => {
    vi.useFakeTimers();
    try {
      const at = fresh();
      let finish: (n: number) => void = () => undefined;
      today.countTodayTasks.mockReturnValue(new Promise<number>((resolve) => (finish = resolve)));
      const pending = getNavCounts('operator', at);
      await vi.advanceTimersByTimeAsync(TODAY_WAIT_MS + 10);
      const counts = await pending;
      expect(counts.today).toBeUndefined();
      expect(counts).toMatchObject({ overdue: 3, needsCall: 1 });
      finish(9);
      expect((await getNavCounts('operator', at + 1000)).today).toBe(9);
      expect(today.countTodayTasks).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failing Today count leaves the badge out and keeps the invoice counts', async () => {
    today.countTodayTasks.mockRejectedValue(new Error('connection refused'));
    const counts = await getNavCounts('admin', fresh());
    expect(counts.today).toBeUndefined();
    expect(counts).toMatchObject({ overdue: 3, needsCall: 1 });
  });
});

describe('Today page helpers', () => {
  it('builds the page links and reads the flags', () => {
    expect(todayHref()).toBe('/today');
    expect(todayHref({ all: true })).toBe('/today?all=1');
    expect(todayHref({ all: true, hidden: true })).toBe('/today?all=1&hidden=1');
    expect(todayHref({ hidden: true })).toBe('/today?hidden=1');
    expect(flagParam('1')).toBe(true);
    expect(flagParam(['1', '0'])).toBe(true);
    expect(flagParam('0')).toBe(false);
    expect(flagParam(undefined)).toBe(false);
  });

  it('words a logged call', () => {
    expect(loggedText('no_answer', '2026-12-10', '2026-12-08')).toBe('Logged: No answer. Back on the list on 10 Dec.');
    expect(loggedText('called', '2027-01-04', '2026-12-28')).toBe('Logged: Talked. Back on the list on 4 Jan 2027.');
  });
});

describe('logContactAction', () => {
  const day = todayIso();
  const logged = { id: 41, customerKey: 'DEV1001', customerName: 'Salon Test', outcome: 'called', hideUntil: '2026-12-15' };
  const revalidated = () => next.revalidatePath.mock.calls.map((call) => call.join(' '));

  beforeEach(() => {
    vi.clearAllMocks();
    session.requirePermission.mockResolvedValue({ username: 'ann', role: 'operator' });
    today.logContact.mockResolvedValue(logged);
  });
  afterEach(() => vi.useRealTimers());

  it('needs sales.contact, logs with the user and today, and refreshes the pages that show calls', async () => {
    const result = await logContactAction({ customerKey: ' DEV1001 ', outcome: 'called', note: '  call back after 3  ' });
    expect(session.requirePermission).toHaveBeenCalledWith('sales.contact');
    expect(today.logContact).toHaveBeenCalledWith({
      customerKey: 'DEV1001',
      outcome: 'called',
      note: 'call back after 3',
      snoozeUntil: null,
      createdBy: 'ann',
      today: day,
    });
    expect(result).toEqual({ ok: true, id: 41, customerKey: 'DEV1001', outcome: 'called', hideUntil: '2026-12-15' });
    expect(revalidated()).toEqual(['/today', '/sales', '/customers/[key] page']);
  });

  it('a role without the permission gets the permission message and nothing is logged', async () => {
    session.requirePermission.mockRejectedValue(new UserFacingError('You do not have permission to do this.', 403));
    expect(await logContactAction({ customerKey: 'DEV1001', outcome: 'called' })).toEqual({
      ok: false,
      error: 'You do not have permission to do this.',
    });
    expect(today.logContact).not.toHaveBeenCalled();
    expect(next.revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    [{ customerKey: 'DEV1001', outcome: 'maybe' }, 'Pick what happened on the call.'],
    [{ customerKey: '', outcome: 'called' }, 'Unknown customer. Refresh the page.'],
    [{ customerKey: 'DEV1001', outcome: 'called', note: 'x'.repeat(TODAY_RULES.noteMaxLength + 1) }, `Keep the note under ${TODAY_RULES.noteMaxLength} characters.`],
    [{ customerKey: 'DEV1001', outcome: 'snoozed', snoozeUntil: null }, 'Pick the day to call again.'],
    [{ customerKey: 'DEV1001', outcome: 'snoozed', snoozeUntil: '2000-01-01' }, `Pick a day between tomorrow and ${TODAY_RULES.snoozeMaxDays} days from now.`],
  ])('refuses bad input %#', async (input, error) => {
    expect(await logContactAction(input)).toEqual({ ok: false, error });
    expect(today.logContact).not.toHaveBeenCalled();
    expect(next.revalidatePath).not.toHaveBeenCalled();
  });

  it('accepts a snooze in range and passes the day on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
    today.logContact.mockResolvedValue({ ...logged, outcome: 'snoozed', hideUntil: '2026-12-20' });
    const result = await logContactAction({ customerKey: 'DEV1001', outcome: 'snoozed', snoozeUntil: '2026-12-20' });
    expect(result).toMatchObject({ ok: true, outcome: 'snoozed', hideUntil: '2026-12-20' });
    expect(today.logContact).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'snoozed', snoozeUntil: '2026-12-20', today: '2026-12-08' }));
  });

  it('never throws: a database error becomes a short message with a reference', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    today.logContact.mockRejectedValue(new Error('relation "x" does not exist'));
    const result = await logContactAction({ customerKey: 'DEV1001', outcome: 'no_answer' });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/^Could not save the call \(ref [0-9a-f]{8}\)$/);
    expect(next.revalidatePath).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('a missing input object is refused, not a crash', async () => {
    expect((await logContactAction(null as never)).ok).toBe(false);
  });

  it('"Sent a message" is logged like any outcome; without update 005 the operator gets the clear message', async () => {
    today.logContact.mockResolvedValue({ ...logged, outcome: 'messaged', hideUntil: '2026-12-12' });
    expect(await logContactAction({ customerKey: 'DEV1001', outcome: 'messaged' })).toMatchObject({ ok: true, outcome: 'messaged' });
    expect(today.logContact).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'messaged', note: null, snoozeUntil: null }));
    vi.clearAllMocks();
    today.logContact.mockRejectedValue(new UserFacingError(MESSAGED_MISSING_TEXT, 409));
    expect(await logContactAction({ customerKey: 'DEV1001', outcome: 'messaged' })).toEqual({ ok: false, error: MESSAGED_MISSING_TEXT });
    expect(next.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('undoContactAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.requirePermission.mockResolvedValue({ username: 'ann', role: 'accountant' });
    today.undoContact.mockResolvedValue({ undone: true, outcome: 'undone', customerKey: 'DEV1001' });
  });

  it('needs sales.contact and undoes only the user’s own call', async () => {
    expect(await undoContactAction(41)).toEqual({ ok: true });
    expect(session.requirePermission).toHaveBeenCalledWith('sales.contact');
    expect(today.undoContact).toHaveBeenCalledWith(41, 'ann');
    expect(next.revalidatePath).toHaveBeenCalledWith('/today');
  });

  it('says when it is too late (or not their call)', async () => {
    today.undoContact.mockResolvedValue({ undone: false, outcome: 'refused', customerKey: null });
    expect(await undoContactAction(41)).toEqual({ ok: false, error: UNDO_TOO_LATE_TEXT });
    expect(next.revalidatePath).not.toHaveBeenCalled();
  });

  it('a call that is already undone (another tab, a retry) is not "too late"', async () => {
    today.undoContact.mockResolvedValue({ undone: false, outcome: 'gone', customerKey: null });
    expect(await undoContactAction(41)).toEqual({ ok: true, alreadyUndone: true });
    expect(next.revalidatePath).toHaveBeenCalledWith('/today');
  });

  it.each([0, -1, 1.5, Number.NaN])('refuses the id %s', async (id) => {
    expect(await undoContactAction(id)).toEqual({ ok: false, error: 'Unknown call. Refresh the page.' });
    expect(today.undoContact).not.toHaveBeenCalled();
  });
});
