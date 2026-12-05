import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const users = vi.hoisted(() => ({ findLoginUser: vi.fn(), recordLogin: vi.fn() }));
vi.mock('@/lib/users', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/users')>()),
  findLoginUser: users.findLoginUser,
  recordLogin: users.recordLogin,
}));

import { POST } from '@/app/api/login/route';
import { hashPassword } from '@/lib/password';
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session';
import { trackedKeyCounts } from '@/lib/login-limit';

let ipCounter = 0;
function login(body: Record<string, unknown>) {
  ipCounter += 1;
  return POST(
    new NextRequest('http://crm.test/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${ipCounter}` },
      body: JSON.stringify(body),
    }),
  );
}

function loginFrom(ip: string, body: Record<string, unknown>) {
  return POST(
    new NextRequest('http://crm.test/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify(body),
    }),
  );
}

async function sessionOf(response: Response) {
  const cookie = response.headers.get('set-cookie') || '';
  const match = cookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  return match ? verifySessionToken(decodeURIComponent(match[1])) : null;
}

let saraHash = '';

beforeEach(async () => {
  vi.stubEnv('CRM_SESSION_SECRET', 'a-long-enough-test-secret-123');
  vi.stubEnv('CRM_USERNAME', 'boss');
  vi.stubEnv('CRM_PASSWORD', 'env-admin-password-1');
  vi.stubEnv('CRM_SESSION_VERSION', '');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  users.findLoginUser.mockReset().mockResolvedValue(null);
  users.recordLogin.mockReset().mockResolvedValue(undefined);
  if (!saraHash) saraHash = await hashPassword('sara-password-123');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const sara = (over: Record<string, unknown> = {}) => ({
  username: 'sara',
  displayName: 'Sara',
  role: 'accountant',
  active: true,
  sessionVersion: 4,
  createdAt: null,
  updatedAt: null,
  lastLoginAt: null,
  passwordHash: saraHash,
  ...over,
});

describe('POST /api/login', () => {
  it('a named user signs in with role and session version in the token', async () => {
    users.findLoginUser.mockResolvedValue(sara());
    const response = await login({ username: 'Sara', password: 'sara-password-123', next: '/tax' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, next: '/tax' });
    expect(await sessionOf(response)).toMatchObject({ u: 'sara', r: 'accountant', uv: 4 });
    expect(users.recordLogin).toHaveBeenCalledWith('sara');
  });

  it('a wrong password or a disabled user gets the same 401', async () => {
    users.findLoginUser.mockResolvedValue(sara());
    const wrong = await login({ username: 'sara', password: 'nope-nope-nope' });
    users.findLoginUser.mockResolvedValue(sara({ active: false }));
    const disabled = await login({ username: 'sara', password: 'sara-password-123' });
    expect(wrong.status).toBe(401);
    expect(disabled.status).toBe(401);
    expect(await wrong.json()).toEqual(await disabled.json());
    expect(users.recordLogin).not.toHaveBeenCalled();
  });

  it('falls back to the env admin (role admin, no uv) when no row matches', async () => {
    const response = await login({ username: 'boss', password: 'env-admin-password-1' });
    expect(response.status).toBe(200);
    const session = await sessionOf(response);
    expect(session).toMatchObject({ u: 'boss', r: 'admin' });
    expect(session).not.toHaveProperty('uv');
  });

  it('an unknown user gets the same 401 as a wrong env password', async () => {
    const unknown = await login({ username: 'nobody', password: 'whatever-123' });
    const wrongEnv = await login({ username: 'boss', password: 'whatever-123' });
    expect(unknown.status).toBe(401);
    expect(wrongEnv.status).toBe(401);
    expect(await unknown.json()).toEqual(await wrongEnv.json());
  });

  it('the env placeholder password never works', async () => {
    vi.stubEnv('CRM_PASSWORD', 'change-this-password');
    const response = await login({ username: 'boss', password: 'change-this-password' });
    expect(response.status).toBe(401);
  });

  it('database down: the env admin still gets in, every other attempt gets the same 503', async () => {
    users.findLoginUser.mockRejectedValue(new Error('db down'));
    expect((await login({ username: 'boss', password: 'env-admin-password-1' })).status).toBe(200);
    const named = await login({ username: 'sara', password: 'sara-password-123' });
    const envWrongPassword = await login({ username: 'boss', password: 'wrong-password-123' });
    // The env admin username with a wrong password answers exactly like any other name (no enumeration).
    expect(named.status).toBe(503);
    expect(envWrongPassword.status).toBe(503);
    expect(await envWrongPassword.json()).toEqual(await named.json());
  });

  it('refuses everything without a session secret', async () => {
    vi.stubEnv('CRM_SESSION_SECRET', 'short');
    vi.stubEnv('CRM_AUTH_TOKEN', '');
    vi.stubEnv('CRM_TOKEN', '');
    expect((await login({ username: 'boss', password: 'env-admin-password-1' })).status).toBe(500);
  });

  it('an over-long username or password gets the generic 401 and stores nothing', async () => {
    const before = trackedKeyCounts();
    const longUser = await login({ username: 'x'.repeat(129), password: 'whatever-123' });
    const longPassword = await login({ username: 'boss', password: 'p'.repeat(1025) });
    const wrong = await login({ username: 'nobody-else', password: 'whatever-123' });
    expect(longUser.status).toBe(401);
    expect(longPassword.status).toBe(401);
    expect(await longUser.json()).toEqual(await wrong.json());
    expect(await longPassword.json()).toEqual({ error: 'Username or password is incorrect.' });
    // Only the normal wrong attempt was reserved (one IP, one username); the long ones never reached the DB.
    expect(trackedKeyCounts()).toEqual({ ip: before.ip + 1, user: before.user + 1 });
    expect(users.findLoginUser).toHaveBeenCalledTimes(1);
  });

  it('usernames up to 128 and passwords up to 1024 characters are still checked normally', async () => {
    const response = await login({ username: 'u'.repeat(128), password: 'p'.repeat(1024) });
    expect(response.status).toBe(401);
    expect(users.findLoginUser).toHaveBeenCalledWith('u'.repeat(128));
  });

  it('refuses a body whose Content-Length is above 16 KB before reading it', async () => {
    const response = await POST(
      new NextRequest('http://crm.test/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(16 * 1024 + 1), 'x-forwarded-for': '10.5.0.1' },
        body: '{}',
      }),
    );
    expect(response.status).toBe(413);
    expect(users.findLoginUser).not.toHaveBeenCalled();
  });

  it('refuses a streamed body above 16 KB without a Content-Length header', async () => {
    const chunk = new TextEncoder().encode('a'.repeat(8 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 10) controller.close();
        else {
          sent += 1;
          controller.enqueue(chunk);
        }
      },
    });
    const response = await POST(
      new NextRequest('http://crm.test/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.5.0.2' },
        body: stream,
        duplex: 'half',
      } as ConstructorParameters<typeof NextRequest>[1]),
    );
    expect(response.status).toBe(413);
    expect(sent).toBeLessThan(10);
    expect(users.findLoginUser).not.toHaveBeenCalled();
  });

  it('own successful logins do not reset the IP failure counter', async () => {
    const ip = '10.6.0.1';
    for (let i = 0; i < 9; i += 1) {
      expect((await loginFrom(ip, { username: `guess${i}`, password: 'wrong-password-1' })).status).toBe(401);
    }
    expect((await loginFrom(ip, { username: 'boss', password: 'env-admin-password-1' })).status).toBe(200);
    expect((await loginFrom(ip, { username: 'guess9', password: 'wrong-password-1' })).status).toBe(401);
    expect((await loginFrom(ip, { username: 'boss', password: 'env-admin-password-1' })).status).toBe(429);
  });
});
