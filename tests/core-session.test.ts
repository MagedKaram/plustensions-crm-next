import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  constantTimeEqual,
  cookieOptions,
  cookieSecure,
  createSessionToken,
  isSessionConfigured,
  safeNextPath,
  SESSION_TTL_SECONDS,
  verifySessionToken,
} from '@/lib/session';

const SECRET = 'a-long-enough-test-secret-123';
const HOUR = 3600 * 1000;

beforeEach(() => {
  // Start every test from a known environment (nothing leaks in from the shell).
  vi.stubEnv('CRM_SESSION_SECRET', '');
  vi.stubEnv('CRM_AUTH_TOKEN', SECRET);
  vi.stubEnv('CRM_TOKEN', '');
  vi.stubEnv('CRM_SESSION_VERSION', '');
  vi.stubEnv('CRM_COOKIE_SECURE', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('session secret', () => {
  it('refuses a secret under 16 characters', async () => {
    vi.stubEnv('CRM_AUTH_TOKEN', 'short');
    expect(isSessionConfigured()).toBe(false);
    expect(await verifySessionToken('v1.x.y')).toBeNull();
    await expect(createSessionToken('admin')).rejects.toThrow(/not configured/);
  });

  it('refuses the .env.example placeholder secret', async () => {
    vi.stubEnv('CRM_AUTH_TOKEN', 'change-this-long-random-token');
    expect(isSessionConfigured()).toBe(false);
    vi.stubEnv('CRM_AUTH_TOKEN', 'CHANGE-THIS-but-long-enough-anyway');
    expect(isSessionConfigured()).toBe(false);
  });

  it('refuses when nothing is configured', () => {
    vi.stubEnv('CRM_AUTH_TOKEN', '');
    expect(isSessionConfigured()).toBe(false);
  });

  it('accepts CRM_AUTH_TOKEN, CRM_TOKEN or CRM_SESSION_SECRET of 16+ characters', () => {
    expect(isSessionConfigured()).toBe(true);
    vi.stubEnv('CRM_AUTH_TOKEN', '');
    vi.stubEnv('CRM_TOKEN', 'legacy-token-0123456789');
    expect(isSessionConfigured()).toBe(true);
    vi.stubEnv('CRM_TOKEN', '');
    vi.stubEnv('CRM_SESSION_SECRET', '  sixteen-chars-ok  ');
    expect(isSessionConfigured()).toBe(true);
  });

  it('CRM_SESSION_SECRET takes precedence (tokens signed with the old secret stop working)', async () => {
    const t = await createSessionToken('admin');
    vi.stubEnv('CRM_SESSION_SECRET', 'another-long-secret-456789');
    expect(await verifySessionToken(t)).toBeNull();
    const t2 = await createSessionToken('admin');
    expect((await verifySessionToken(t2))?.u).toBe('admin');
  });

  it('CRM_TOKEN is used only when CRM_AUTH_TOKEN is empty', async () => {
    vi.stubEnv('CRM_TOKEN', 'legacy-token-0123456789');
    const t = await createSessionToken('admin');
    vi.stubEnv('CRM_TOKEN', 'other-legacy-token-0123456789');
    expect((await verifySessionToken(t))?.u).toBe('admin');
  });
});

describe('session token', () => {
  it('has the v1.<payload>.<signature> shape and verifies', async () => {
    const now = Date.UTC(2025, 5, 1, 12);
    const t = await createSessionToken('admin', now);
    expect(t).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const payload = await verifySessionToken(t, now);
    expect(payload).toEqual({
      u: 'admin',
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + SESSION_TTL_SECONDS,
      sv: '1',
    });
  });

  it('the raw secret (old cookie value) no longer works', async () => {
    expect(await verifySessionToken(SECRET)).toBeNull();
  });

  it('rejects a tampered signature', async () => {
    const t = await createSessionToken('admin');
    const [v, p, sig] = t.split('.');
    const flip = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
    expect(await verifySessionToken(`${v}.${p}.${flip}`)).toBeNull();
  });

  it('rejects a tampered payload', async () => {
    const t = await createSessionToken('admin');
    const [v, , sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ u: 'admin', iat: 1, exp: 9999999999, sv: '1' })).toString('base64url');
    expect(await verifySessionToken(`${v}.${forged}.${sig}`)).toBeNull();
  });

  it('expires after 12 hours', async () => {
    const now = Date.now();
    const t = await createSessionToken('admin', now);
    expect(SESSION_TTL_SECONDS).toBe(12 * 3600);
    expect(await verifySessionToken(t, now + 11 * HOUR)).not.toBeNull();
    expect(await verifySessionToken(t, now + 12 * HOUR)).toBeNull();
    expect(await verifySessionToken(t, now + 13 * HOUR)).toBeNull();
  });

  it('rejects a token issued in the future (more than 60 s of clock skew)', async () => {
    const now = Date.now();
    const t = await createSessionToken('admin', now + 5 * 60 * 1000);
    expect(await verifySessionToken(t, now)).toBeNull();
  });

  it('bumping CRM_SESSION_VERSION logs everyone out', async () => {
    const t = await createSessionToken('admin');
    vi.stubEnv('CRM_SESSION_VERSION', '2');
    expect(await verifySessionToken(t)).toBeNull();
    const t2 = await createSessionToken('admin');
    expect((await verifySessionToken(t2))?.sv).toBe('2');
    vi.stubEnv('CRM_SESSION_VERSION', '');
    expect((await verifySessionToken(t))?.u).toBe('admin');
  });

  it('rejects junk', async () => {
    expect(await verifySessionToken('v1..')).toBeNull();
    expect(await verifySessionToken('x'.repeat(5000))).toBeNull();
    expect(await verifySessionToken(undefined)).toBeNull();
    expect(await verifySessionToken(null)).toBeNull();
    expect(await verifySessionToken('')).toBeNull();
    expect(await verifySessionToken('v2.a.b')).toBeNull();
    expect(await verifySessionToken('v1.a.b.c')).toBeNull();
  });

  it('constantTimeEqual compares strings', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'ab')).toBe(false);
  });
});

describe('safeNextPath', () => {
  it.each<[unknown, string]>([
    ['/', '/'],
    ['/tax?x=1#a', '/tax?x=1#a'],
    ['/accountant', '/accountant'],
    ['//evil.com', '/'],
    ['/\\evil.com', '/'],
    ['/\t/evil.com', '/'],
    ['/\n/evil.com', '/'],
    ['https://evil.com', '/'],
    ['evil.com', '/'],
    ['/%2F%2Fevil.com', '/%2F%2Fevil.com'],
    ['/login?next=//x', '/'],
    [undefined, '/'],
    [42, '/'],
    ['/a/../..//evil.com', '/'],
  ])('safeNextPath(%j) = %j', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});

describe('cookieSecure', () => {
  it('is on by default in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(cookieSecure()).toBe(true);
    expect(cookieOptions().secure).toBe(true);
  });

  it('CRM_COOKIE_SECURE=false turns it off in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CRM_COOKIE_SECURE', 'false');
    expect(cookieSecure()).toBe(false);
  });

  it('is off outside production unless CRM_COOKIE_SECURE=true', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(cookieSecure()).toBe(false);
    vi.stubEnv('CRM_COOKIE_SECURE', ' TRUE ');
    expect(cookieSecure()).toBe(true);
  });

  it('cookieOptions are httpOnly, lax, path / and 12 h by default', () => {
    expect(cookieOptions()).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', maxAge: SESSION_TTL_SECONDS });
    expect(cookieOptions(0).maxAge).toBe(0);
  });
});
