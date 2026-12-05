import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type LoginLimit = typeof import('@/lib/login-limit');

const MINUTE = 60 * 1000;
let L: LoginLimit;

beforeEach(async () => {
  // The limiter keeps its counters in module-level maps: load a fresh copy for every test.
  vi.resetModules();
  L = await import('@/lib/login-limit');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('per-IP block', () => {
  it('9 failures do not block, the 10th does, and it lifts after 15 minutes', () => {
    const now = Date.UTC(2025, 0, 1, 10);
    for (let i = 0; i < 9; i += 1) L.reserveAttempt('1.2.3.4', 'admin', now);
    expect(L.ipRetryAfterSeconds('1.2.3.4', now)).toBe(0);
    L.reserveAttempt('1.2.3.4', 'admin', now);
    expect(L.ipRetryAfterSeconds('1.2.3.4', now)).toBe(15 * 60);
    expect(L.ipRetryAfterSeconds('1.2.3.4', now + 10 * MINUTE)).toBe(5 * 60);
    expect(L.ipRetryAfterSeconds('1.2.3.4', now + 15 * MINUTE - 1)).toBe(1);
    expect(L.ipRetryAfterSeconds('1.2.3.4', now + 15 * MINUTE)).toBe(0);
  });

  it('another IP is not blocked', () => {
    const now = Date.now();
    for (let i = 0; i < 10; i += 1) L.reserveAttempt('1.2.3.4', 'admin', now);
    expect(L.ipRetryAfterSeconds('5.6.7.8', now)).toBe(0);
  });

  it('a successful login gives back only its own reservation, not the earlier IP failures', () => {
    const now = Date.now();
    for (let i = 0; i < 9; i += 1) L.reserveAttempt('1.2.3.4', `victim${i}`, now);
    // The insider's own correct login: reserved, then given back.
    L.reserveAttempt('1.2.3.4', 'insider', now);
    L.recordSuccess('1.2.3.4', 'insider', now);
    expect(L.ipRetryAfterSeconds('1.2.3.4', now)).toBe(0);
    // 9 failures are still counted: one more guess blocks the IP.
    L.reserveAttempt('1.2.3.4', 'victim9', now);
    expect(L.ipRetryAfterSeconds('1.2.3.4', now)).toBe(15 * 60);
  });

  it('interleaving own successful logins never resets the IP block', () => {
    const now = Date.now();
    for (let i = 0; i < 20; i += 1) {
      L.reserveAttempt('1.2.3.4', 'insider', now);
      L.recordSuccess('1.2.3.4', 'insider', now);
      if (L.ipRetryAfterSeconds('1.2.3.4', now) > 0) break;
      L.reserveAttempt('1.2.3.4', 'sara', now);
    }
    expect(L.ipRetryAfterSeconds('1.2.3.4', now)).toBeGreaterThan(0);
  });

  it('a success with nothing reserved for the IP leaves no entry behind', () => {
    const now = Date.now();
    L.reserveAttempt('1.2.3.4', 'admin', now);
    L.recordSuccess('1.2.3.4', 'admin', now);
    expect(L.trackedKeyCounts().ip).toBe(0);
    L.recordSuccess('1.2.3.4', 'admin', now);
    expect(L.trackedKeyCounts().ip).toBe(0);
  });
});

describe('per-username delay', () => {
  it('adds 200 ms per failure, capped at 2000 ms, case-insensitive', () => {
    const now = Date.now();
    expect(L.usernameDelayMs('admin', now)).toBe(0);
    L.reserveAttempt('10.0.0.1', 'Admin', now);
    expect(L.usernameDelayMs('ADMIN', now)).toBe(200);
    for (let i = 0; i < 20; i += 1) L.reserveAttempt(`10.0.1.${i}`, 'admin', now);
    expect(L.usernameDelayMs('ADMIN', now)).toBe(2000);
    expect(L.usernameDelayMs('admin', now + 15 * MINUTE)).toBe(0);
  });

  it('recordSuccess clears the username delay', () => {
    const now = Date.now();
    for (let i = 0; i < 3; i += 1) L.reserveAttempt('10.0.0.1', 'admin', now);
    L.recordSuccess('10.0.0.1', 'ADMIN', now);
    expect(L.usernameDelayMs('admin', now)).toBe(0);
  });
});

describe('memory bounds', () => {
  it('keys usernames on the first 128 lowercase characters', () => {
    const now = Date.now();
    const long = 'A'.repeat(128);
    L.reserveAttempt('10.0.0.1', `${long}${'x'.repeat(5000)}`, now);
    L.reserveAttempt('10.0.0.2', `${long}${'y'.repeat(5000)}`, now);
    expect(L.trackedKeyCounts().user).toBe(1);
    expect(L.usernameDelayMs('a'.repeat(128), now)).toBe(400);
  });

  it('sweeps expired entries on access at most once per minute, not only at 5000 keys', () => {
    const start = Date.UTC(2025, 0, 1, 10);
    for (let i = 0; i < 100; i += 1) L.reserveAttempt(`10.3.0.${i}`, `user${i}`, start);
    expect(L.trackedKeyCounts()).toEqual({ ip: 100, user: 100 });
    // Still inside the window: nothing is swept.
    L.ipRetryAfterSeconds('10.9.9.9', start + 14 * MINUTE);
    expect(L.trackedKeyCounts()).toEqual({ ip: 100, user: 100 });
    // After the window, the next access sweeps every map.
    L.ipRetryAfterSeconds('10.9.9.9', start + 15 * MINUTE);
    expect(L.trackedKeyCounts()).toEqual({ ip: 0, user: 0 });
  });

  it('does not sweep again within the same minute', () => {
    const start = Date.UTC(2025, 0, 1, 10);
    L.reserveAttempt('10.4.0.1', 'early', start);
    // This access sweeps (more than a minute since the last one), but nothing has expired yet.
    L.reserveAttempt('10.4.0.2', 'late', start + 15 * MINUTE - 30 * 1000);
    // 'early' has expired now, but the last sweep was only 30 s ago: it stays until the next sweep.
    L.ipRetryAfterSeconds('10.9.9.9', start + 15 * MINUTE);
    expect(L.trackedKeyCounts()).toEqual({ ip: 2, user: 2 });
    L.ipRetryAfterSeconds('10.9.9.9', start + 15 * MINUTE + 30 * 1000);
    expect(L.trackedKeyCounts()).toEqual({ ip: 1, user: 1 });
  });
});

describe('global soft delay', () => {
  it('delays every username once more than 50 failures came from anywhere, max 3000 ms', () => {
    const now = Date.now();
    for (let i = 0; i < 50; i += 1) L.reserveAttempt(`10.1.${i}.1`, `spray${i}`, now);
    expect(L.usernameDelayMs('fresh-user', now)).toBe(0);
    for (let i = 50; i < 60; i += 1) L.reserveAttempt(`10.1.${i}.1`, `spray${i}`, now);
    expect(L.usernameDelayMs('fresh-user', now)).toBe(1000);
    for (let i = 60; i < 200; i += 1) L.reserveAttempt(`10.1.${i}.1`, `spray${i}`, now);
    expect(L.usernameDelayMs('fresh-user', now)).toBe(3000);
    // Never blocks: a fresh IP is still allowed to try.
    expect(L.ipRetryAfterSeconds('10.9.9.9', now)).toBe(0);
  });

  it('a success gives back its own reservation only', () => {
    const now = Date.now();
    for (let i = 0; i < 52; i += 1) L.reserveAttempt(`10.2.${i}.1`, `spray${i}`, now);
    expect(L.usernameDelayMs('fresh-user', now)).toBe(200);
    L.recordSuccess('10.2.0.1', 'spray0', now);
    expect(L.usernameDelayMs('fresh-user', now)).toBe(100);
  });
});

describe('clientIp', () => {
  it('uses the last X-Forwarded-For entry (the one the proxy saw)', () => {
    expect(L.clientIp(new Headers({ 'x-forwarded-for': '6.6.6.6, 10.0.0.9' }))).toBe('10.0.0.9');
    expect(L.clientIp(new Headers({ 'x-forwarded-for': ' 10.0.0.9 , ' }))).toBe('10.0.0.9');
  });

  it('falls back to "unknown"', () => {
    expect(L.clientIp(new Headers())).toBe('unknown');
    expect(L.clientIp(new Headers({ 'x-forwarded-for': ' , ' }))).toBe('unknown');
  });

  it('ignores X-Real-IP by default', () => {
    vi.stubEnv('CRM_TRUST_X_REAL_IP', '');
    expect(L.clientIp(new Headers({ 'x-real-ip': '8.8.8.8', 'x-forwarded-for': '6.6.6.6' }))).toBe('6.6.6.6');
    expect(L.clientIp(new Headers({ 'x-real-ip': '8.8.8.8' }))).toBe('unknown');
    vi.stubEnv('CRM_TRUST_X_REAL_IP', 'true');
    expect(L.clientIp(new Headers({ 'x-real-ip': '8.8.8.8', 'x-forwarded-for': '6.6.6.6' }))).toBe('6.6.6.6');
  });

  it('uses X-Real-IP only with CRM_TRUST_X_REAL_IP=1', () => {
    vi.stubEnv('CRM_TRUST_X_REAL_IP', '1');
    expect(L.clientIp(new Headers({ 'x-real-ip': '8.8.8.8', 'x-forwarded-for': '6.6.6.6' }))).toBe('8.8.8.8');
    expect(L.clientIp(new Headers({ 'x-real-ip': '  ', 'x-forwarded-for': '6.6.6.6' }))).toBe('6.6.6.6');
  });
});
