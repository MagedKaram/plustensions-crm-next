// Password hashing for named CRM users (Node runtime only: uses node:crypto).
//
// Stored format: 'scrypt$N$r$p$<salt>$<hash>' with salt and hash in base64url.
// Defaults: N=16384, r=8, p=1, 16-byte random salt, 32-byte key (about 16 MiB of memory per hash).

import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

export const SCRYPT_N = 16384;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const SALT_BYTES = 16;
export const KEY_BYTES = 32;
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;

const MAX_MEMORY = 64 * 1024 * 1024;

function scryptAsync(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, keylen, { ...options, maxmem: MAX_MEMORY }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Constant-time comparison of two strings of any length (compares SHA-256 digests). */
export function safeEqual(a: string, b: string): boolean {
  const left = createHash('sha256').update(String(a ?? ''), 'utf8').digest();
  const right = createHash('sha256').update(String(b ?? ''), 'utf8').digest();
  return timingSafeEqual(left, right);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scryptAsync(password, salt, KEY_BYTES, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return ['scrypt', SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

type ParsedHash = { N: number; r: number; p: number; salt: Buffer; hash: Buffer };

const isPowerOfTwo = (n: number) => Number.isInteger(n) && n > 1 && (n & (n - 1)) === 0;

/** Parses a stored hash; null when it is not a well-formed scrypt hash with sane parameters. */
export function parsePasswordHash(stored: string): ParsedHash | null {
  if (typeof stored !== 'string') return null;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [N, r, p] = parts.slice(1, 4).map((x) => (/^\d{1,8}$/.test(x) ? Number(x) : NaN));
  if (!isPowerOfTwo(N) || N < 1024 || N > 1 << 20) return null;
  if (!Number.isInteger(r) || r < 1 || r > 32) return null;
  if (!Number.isInteger(p) || p < 1 || p > 16) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(parts[4]) || !/^[A-Za-z0-9_-]+$/.test(parts[5])) return null;
  const salt = Buffer.from(parts[4], 'base64url');
  const hash = Buffer.from(parts[5], 'base64url');
  if (salt.length < 8 || salt.length > 64 || hash.length < 16 || hash.length > 64) return null;
  return { N, r, p, salt, hash };
}

/** True when `password` matches `stored`. Malformed hashes never match. The final compare is constant time. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parsePasswordHash(stored);
  if (!parsed || typeof password !== 'string' || password.length > PASSWORD_MAX_LENGTH) {
    // Same cost as a real check, so a broken row does not answer faster than a wrong password.
    await dummyPasswordCheck(String(password ?? ''));
    return false;
  }
  try {
    const key = await scryptAsync(password, parsed.salt, parsed.hash.length, { N: parsed.N, r: parsed.r, p: parsed.p });
    return timingSafeEqual(key, parsed.hash);
  } catch {
    return false;
  }
}

const DUMMY_SALT = Buffer.alloc(SALT_BYTES, 7);

/**
 * One scrypt run with the default parameters whose result is thrown away. The login route calls it when
 * no named user matched, so "unknown user" costs as much time as "wrong password" (no user enumeration).
 */
export async function dummyPasswordCheck(password: string): Promise<false> {
  try {
    await scryptAsync(password.slice(0, PASSWORD_MAX_LENGTH), DUMMY_SALT, KEY_BYTES, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  } catch {
    // ignore
  }
  return false;
}

/** Null when the password is acceptable for `username`, otherwise the reason (shown to the admin). */
export function passwordPolicyError(password: string, username = ''): string | null {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    return `The password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) return `The password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
  if (password.trim() === '') return 'The password cannot be only spaces.';
  if (username && password.trim().toLowerCase() === username.trim().toLowerCase()) {
    return 'The password cannot be the same as the username.';
  }
  if (/^change-this/i.test(password.trim())) return 'Choose a real password, not the "change-this" placeholder.';
  return null;
}
