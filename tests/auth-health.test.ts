import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), usersTableAvailable: vi.fn() }));
vi.mock('@/lib/session-server', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/users', () => ({ usersTableAvailable: mocks.usersTableAvailable }));

import { GET } from '@/app/api/health/route';

const health = () => GET(new NextRequest('http://crm.test/api/health', { headers: { host: 'crm.test' } }));

beforeEach(() => {
  vi.stubEnv('CRM_SESSION_SECRET', 'a-long-enough-test-secret-123');
  mocks.getCurrentUser.mockReset();
  mocks.usersTableAvailable.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('GET /api/health', () => {
  it('answers only {ok: true} without a valid user (signed out, disabled or signed out everywhere)', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const response = await health();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.usersTableAvailable).not.toHaveBeenCalled();
  });

  it('answers only {ok: true} when the user check fails', async () => {
    mocks.getCurrentUser.mockRejectedValue(new Error('db down'));
    expect(await (await health()).json()).toEqual({ ok: true });
  });

  it('shows config details to a valid non-admin user, without usersConfigured', async () => {
    mocks.getCurrentUser.mockResolvedValue({ username: 'sara', role: 'accountant', source: 'db' });
    const body = await (await health()).json();
    expect(body).toMatchObject({ ok: true, sessionConfigured: true, host: 'crm.test' });
    expect(body).not.toHaveProperty('usersConfigured');
    expect(mocks.usersTableAvailable).not.toHaveBeenCalled();
  });

  it('admins also see usersConfigured (false on a database error)', async () => {
    mocks.getCurrentUser.mockResolvedValue({ username: 'boss', role: 'admin', source: 'env' });
    expect(await (await health()).json()).toMatchObject({ usersConfigured: true });
    mocks.usersTableAvailable.mockRejectedValue(new Error('db down'));
    expect(await (await health()).json()).toMatchObject({ usersConfigured: false });
  });
});
