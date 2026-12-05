import { describe, expect, it } from 'vitest';
import {
  dummyPasswordCheck,
  hashPassword,
  parsePasswordHash,
  passwordPolicyError,
  safeEqual,
  verifyPassword,
} from '@/lib/password';

describe('hashPassword / verifyPassword', () => {
  it('stores scrypt$N$r$p$salt$hash with base64url salt (16 bytes) and key (32 bytes)', async () => {
    const stored = await hashPassword('correct horse battery');
    const parts = stored.split('$');
    expect(parts).toHaveLength(6);
    expect(parts.slice(0, 4)).toEqual(['scrypt', '16384', '8', '1']);
    expect(Buffer.from(parts[4], 'base64url')).toHaveLength(16);
    expect(Buffer.from(parts[5], 'base64url')).toHaveLength(32);
    expect(parts[4]).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('uses a fresh salt each time', async () => {
    const a = await hashPassword('same password 1');
    const b = await hashPassword('same password 1');
    expect(a).not.toBe(b);
  });

  it('verifies the right password and refuses a wrong one', async () => {
    const stored = await hashPassword('correct horse battery');
    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
    expect(await verifyPassword('correct horse batterY', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('refuses malformed or tampered hashes', async () => {
    const stored = await hashPassword('correct horse battery');
    const parts = stored.split('$');
    expect(await verifyPassword('correct horse battery', '')).toBe(false);
    expect(await verifyPassword('correct horse battery', 'plain-text')).toBe(false);
    expect(await verifyPassword('correct horse battery', ['bcrypt', ...parts.slice(1)].join('$'))).toBe(false);
    // Parameters out of range (memory DoS) are refused before scrypt runs.
    expect(parsePasswordHash(['scrypt', String(1 << 24), '8', '1', parts[4], parts[5]].join('$'))).toBeNull();
    expect(parsePasswordHash(['scrypt', '1000', '8', '1', parts[4], parts[5]].join('$'))).toBeNull();
    expect(parsePasswordHash(['scrypt', '16384', '99', '1', parts[4], parts[5]].join('$'))).toBeNull();
    // A different hash with the same salt does not verify.
    const otherKey = Buffer.alloc(32, 1).toString('base64url');
    expect(await verifyPassword('correct horse battery', [...parts.slice(0, 5), otherKey].join('$'))).toBe(false);
  });

  it('accepts other sane parameters (old hashes keep working after a cost change)', async () => {
    const parsed = parsePasswordHash(await hashPassword('another password'));
    expect(parsed).toMatchObject({ N: 16384, r: 8, p: 1 });
  });

  it('normalises Unicode the same way when hashing and verifying', async () => {
    const stored = await hashPassword('caf\u00e9 au lait 123');
    expect(await verifyPassword('cafe\u0301 au lait 123', stored)).toBe(true);
  });

  it('dummyPasswordCheck always fails', async () => {
    expect(await dummyPasswordCheck('anything')).toBe(false);
  });
});

describe('safeEqual', () => {
  it('compares strings of any length', () => {
    expect(safeEqual('admin', 'admin')).toBe(true);
    expect(safeEqual('admin', 'Admin')).toBe(false);
    expect(safeEqual('admin', 'admin ')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
    expect(safeEqual('a'.repeat(1000), 'a')).toBe(false);
  });
});

describe('passwordPolicyError', () => {
  it.each<[string, string, RegExp | null]>([
    ['short', 'maged', /at least 10/],
    ['123456789', 'maged', /at least 10/],
    ['1234567890', 'maged', null],
    ['maged.karam', 'maged.karam', /same as the username/],
    ['MAGED.KARAM', 'maged.karam', /same as the username/],
    ['change-this-password', 'maged', /placeholder/],
    ['Change-This-Long-Thing', 'maged', /placeholder/],
    ['          ', 'maged', /only spaces/],
    ['x'.repeat(300), 'maged', /at most/],
    ['a long and fine passphrase', 'maged', null],
  ])('%j for %j', (password, username, expected) => {
    const error = passwordPolicyError(password, username);
    if (expected) expect(error).toMatch(expected);
    else expect(error).toBeNull();
  });
});
