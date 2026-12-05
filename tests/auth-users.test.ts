import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const users = vi.hoisted(() => ({ getUserAuthState: vi.fn() }));
const cookieJar = vi.hoisted(() => ({ value: undefined as string | undefined }));

vi.mock('@/lib/users', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/users')>()),
  getUserAuthState: users.getUserAuthState,
}));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => (cookieJar.value ? { value: cookieJar.value } : undefined) }),
}));

import { normalizeDisplayName, normalizeUsername, usernameError, validateNewUser } from '@/lib/users';
import { createSessionToken } from '@/lib/session';
import {
  actorFor,
  getCurrentUser,
  invalidateUserSessionCache,
  requirePermission,
  userFromSession,
} from '@/lib/session-server';

beforeEach(() => {
  vi.stubEnv('CRM_SESSION_SECRET', 'a-long-enough-test-secret-123');
  vi.stubEnv('CRM_SESSION_VERSION', '');
  vi.stubEnv('CRM_USERNAME', 'boss');
  users.getUserAuthState.mockReset();
  invalidateUserSessionCache();
  cookieJar.value = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('username and form validation', () => {
  it('normalises usernames to trimmed lowercase', () => {
    expect(normalizeUsername('  Sara.K ')).toBe('sara.k');
    expect(normalizeUsername(42)).toBe('');
  });

  it.each<[string, RegExp | null]>([
    ['sara', null],
    ['sara.k-2_x', null],
    ['s', /2 to 40/],
    ['sara k', /2 to 40/],
    ['sara@x', /2 to 40/],
    ['a'.repeat(41), /2 to 40/],
    ['boss', /env admin/],
  ])('usernameError(%j)', (name, expected) => {
    const error = usernameError(name);
    if (expected) expect(error).toMatch(expected);
    else expect(error).toBeNull();
  });

  it('display names are trimmed, collapsed and optional', () => {
    expect(normalizeDisplayName('  Sara   Karam ')).toBe('Sara Karam');
    expect(normalizeDisplayName('   ')).toBeNull();
    expect(normalizeDisplayName('x'.repeat(100))).toHaveLength(80);
  });

  it('validateNewUser checks username, role, matching passwords and the policy', () => {
    const base = { username: ' Sara ', displayName: 'Sara', role: 'accountant', password: 'a fine password', passwordConfirm: 'a fine password' };
    expect(validateNewUser(base)).toEqual({
      ok: true,
      value: { username: 'sara', displayName: 'Sara', role: 'accountant', password: 'a fine password' },
    });
    expect(validateNewUser({ ...base, role: 'root' })).toEqual({ ok: false, error: 'Choose a role.' });
    expect(validateNewUser({ ...base, passwordConfirm: 'different!!' })).toMatchObject({ ok: false, error: expect.stringMatching(/do not match/) });
    expect(validateNewUser({ ...base, password: 'short', passwordConfirm: 'short' })).toMatchObject({ ok: false });
    expect(validateNewUser({ ...base, username: 'boss' })).toMatchObject({ ok: false, error: expect.stringMatching(/env admin/) });
  });
});

describe('getCurrentUser / userFromSession', () => {
  const state = (over: Partial<{ active: boolean; sessionVersion: number; role: 'admin' | 'operator' | 'accountant' }> = {}) => ({
    username: 'sara',
    role: 'accountant' as const,
    displayName: 'Sara',
    active: true,
    sessionVersion: 2,
    ...over,
  });

  it('no cookie -> null', async () => {
    expect(await getCurrentUser()).toBeNull();
  });

  it('env admin session (no uv) skips the database; old tokens are admin', async () => {
    cookieJar.value = await createSessionToken('boss');
    expect(await getCurrentUser()).toEqual({ username: 'boss', role: 'admin', displayName: null, source: 'env' });
    expect(users.getUserAuthState).not.toHaveBeenCalled();
  });

  it('named user: active and same session_version -> the user with the role from the database', async () => {
    users.getUserAuthState.mockResolvedValue(state());
    cookieJar.value = await createSessionToken('sara', Date.now(), { role: 'accountant', userVersion: 2 });
    expect(await getCurrentUser()).toEqual({ username: 'sara', role: 'accountant', displayName: 'Sara', source: 'db' });
  });

  it('disabled user, bumped session_version or deleted row -> null', async () => {
    const session = { u: 'sara', iat: 1, exp: 2, sv: '1', r: 'accountant' as const, uv: 2 };
    users.getUserAuthState.mockResolvedValueOnce(state({ active: false }));
    expect(await userFromSession(session)).toBeNull();
    invalidateUserSessionCache();
    users.getUserAuthState.mockResolvedValueOnce(state({ sessionVersion: 3 }));
    expect(await userFromSession(session)).toBeNull();
    invalidateUserSessionCache();
    users.getUserAuthState.mockResolvedValueOnce(null);
    expect(await userFromSession(session)).toBeNull();
  });

  it('a database error fails closed and is not cached', async () => {
    const session = { u: 'sara', iat: 1, exp: 2, sv: '1', r: 'accountant' as const, uv: 2 };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    users.getUserAuthState.mockRejectedValueOnce(new Error('db down'));
    expect(await userFromSession(session)).toBeNull();
    users.getUserAuthState.mockResolvedValueOnce(state());
    expect(await userFromSession(session)).toMatchObject({ username: 'sara' });
  });

  it('caches the database answer for 30 s per username', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 5, 9));
    const session = { u: 'sara', iat: 1, exp: 2, sv: '1', r: 'accountant' as const, uv: 2 };
    users.getUserAuthState.mockResolvedValue(state());
    await userFromSession(session);
    await userFromSession(session);
    expect(users.getUserAuthState).toHaveBeenCalledTimes(1);
    // Disabled meanwhile: still accepted from the cache until 30 s passed.
    users.getUserAuthState.mockResolvedValue(state({ active: false }));
    vi.setSystemTime(Date.UTC(2026, 11, 5, 9, 0, 29));
    expect(await userFromSession(session)).not.toBeNull();
    vi.setSystemTime(Date.UTC(2026, 11, 5, 9, 0, 31));
    expect(await userFromSession(session)).toBeNull();
    expect(users.getUserAuthState).toHaveBeenCalledTimes(2);
  });

  it('requirePermission refuses with 401 without a session and 403 for a missing permission', async () => {
    await expect(requirePermission('users.manage')).rejects.toMatchObject({ status: 401 });
    users.getUserAuthState.mockResolvedValue(state({ role: 'operator' }));
    cookieJar.value = await createSessionToken('sara', Date.now(), { role: 'operator', userVersion: 2 });
    await expect(requirePermission('users.manage')).rejects.toMatchObject({ status: 403 });
    await expect(requirePermission('invoices.act')).resolves.toMatchObject({ username: 'sara', role: 'operator' });
  });

  it('actorFor', () => {
    expect(actorFor({ username: 'sara', role: 'operator' })).toBe('crm:sara');
    expect(actorFor(null)).toBe('crm');
  });
});
