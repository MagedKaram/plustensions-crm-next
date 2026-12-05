import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionToken, sessionRole, SESSION_TTL_SECONDS, verifySessionToken } from '@/lib/session';
import type { Role } from '@/lib/permissions';

const SECRET = 'a-long-enough-test-secret-123';

beforeEach(() => {
  vi.stubEnv('CRM_SESSION_SECRET', SECRET);
  vi.stubEnv('CRM_AUTH_TOKEN', '');
  vi.stubEnv('CRM_TOKEN', '');
  vi.stubEnv('CRM_SESSION_VERSION', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Signs any payload the way lib/session.ts does, to test what verify accepts. */
function forge(payload: Record<string, unknown>): string {
  const body = `v1.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;
}

describe('session token with role and user version', () => {
  it('carries r and uv for a named user', async () => {
    const now = Date.UTC(2026, 11, 5, 9);
    const token = await createSessionToken('sara', now, { role: 'accountant', userVersion: 3 });
    const payload = await verifySessionToken(token, now);
    expect(payload).toEqual({
      u: 'sara',
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + SESSION_TTL_SECONDS,
      sv: '1',
      r: 'accountant',
      uv: 3,
    });
    expect(sessionRole(payload!)).toBe('accountant');
  });

  it('env admin tokens carry the role but no uv', async () => {
    const payload = await verifySessionToken(await createSessionToken('admin', Date.now(), { role: 'admin' }));
    expect(payload?.r).toBe('admin');
    expect(payload).not.toHaveProperty('uv');
  });

  it('old tokens without a role still verify and count as admin', async () => {
    const now = Date.now();
    const old = forge({ u: 'admin', iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600, sv: '1' });
    const payload = await verifySessionToken(old, now);
    expect(payload?.u).toBe('admin');
    expect(payload?.r).toBeUndefined();
    expect(sessionRole(payload!)).toBe('admin');
  });

  it('refuses a signed token with an unknown role or a bad uv', async () => {
    const iat = Math.floor(Date.now() / 1000);
    const base = { u: 'x', iat, exp: iat + 3600, sv: '1' };
    expect(await verifySessionToken(forge(base))).not.toBeNull();
    expect(await verifySessionToken(forge({ ...base, r: 'root' }))).toBeNull();
    expect(await verifySessionToken(forge({ ...base, r: 7 }))).toBeNull();
    expect(await verifySessionToken(forge({ ...base, r: 'operator', uv: 0 }))).toBeNull();
    expect(await verifySessionToken(forge({ ...base, r: 'operator', uv: '2' }))).toBeNull();
    expect(await verifySessionToken(forge({ ...base, r: 'operator', uv: 1.5 }))).toBeNull();
    expect(await verifySessionToken(forge({ ...base, r: 'operator', uv: 2 }))).not.toBeNull();
  });

  it('a role cannot be changed without the secret', async () => {
    const token = await createSessionToken('op', Date.now(), { role: 'operator', userVersion: 1 });
    const [v, p, sig] = token.split('.');
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
    const raised = Buffer.from(JSON.stringify({ ...payload, r: 'admin' })).toString('base64url');
    expect(await verifySessionToken(`${v}.${raised}.${sig}`)).toBeNull();
  });

  it('createSessionToken refuses an invalid role or version', async () => {
    await expect(createSessionToken('x', Date.now(), { role: 'root' as Role })).rejects.toThrow(/role/);
    await expect(createSessionToken('x', Date.now(), { role: 'admin', userVersion: 0 })).rejects.toThrow(/version/);
  });

  it('bumping CRM_SESSION_VERSION also ends named sessions', async () => {
    const token = await createSessionToken('op', Date.now(), { role: 'operator', userVersion: 4 });
    vi.stubEnv('CRM_SESSION_VERSION', '2');
    expect(await verifySessionToken(token)).toBeNull();
  });
});
