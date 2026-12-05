// Signed, expiring session cookie for the CRM.
//
// Cookie value: "v1.<payload>.<signature>"
//   payload   = base64url(JSON {u: username, iat, exp, sv, r?, uv?})   (seconds since epoch)
//   r         = role ('admin' | 'operator' | 'accountant'). Tokens without r were issued before roles
//               existed, by the env admin login, so they count as admin.
//   uv        = the named user's crm_users.session_version. Absent for the env admin (CRM_USERNAME).
//   signature = base64url(HMAC-SHA256(secret, "v1.<payload>"))
//
// The secret is CRM_SESSION_SECRET, or CRM_AUTH_TOKEN / CRM_TOKEN for existing installs. CRM_PASSWORD is
// never used as a secret or as a cookie value. Bumping CRM_SESSION_VERSION (and redeploying) logs out every
// browser at once ("logout everywhere").
//
// Only Web Crypto is used, so this file runs in the middleware (Edge runtime) and in Node route handlers.

import { isRole, type Role } from './permissions';

export const SESSION_COOKIE = 'crm_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 12;

const TOKEN_VERSION = 'v1';
const MIN_SECRET_LENGTH = 16;
const encoder = new TextEncoder();

export type SessionPayload = { u: string; iat: number; exp: number; sv: string; r?: Role; uv?: number };

export type SessionTokenOptions = {
  /** Role stored in the token (the middleware checks page and API permissions against it). */
  role?: Role;
  /** crm_users.session_version of a named user. Leave it out for the env admin. */
  userVersion?: number;
};

function validUserVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function signingSecret(): string {
  const secret = (process.env.CRM_SESSION_SECRET || process.env.CRM_AUTH_TOKEN || process.env.CRM_TOKEN || '').trim();
  // Fail closed on a short secret or the public .env.example placeholder ("change-this-long-random-token"):
  // anyone who read the repo could otherwise sign their own session cookie.
  if (secret.length < MIN_SECRET_LENGTH || /^change-this/i.test(secret)) return '';
  return secret;
}

/** True when a long enough signing secret is configured. Without it nobody can sign in (fail closed). */
export function isSessionConfigured(): boolean {
  return signingSecret() !== '';
}

function sessionVersion(): string {
  return (process.env.CRM_SESSION_VERSION || '1').trim() || '1';
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function sign(data: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return toBase64Url(new Uint8Array(signature));
}

/** Constant-time string comparison (length is not secret here: both sides are fixed-length signatures). */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function createSessionToken(
  username: string,
  now = Date.now(),
  options: SessionTokenOptions = {},
): Promise<string> {
  const secret = signingSecret();
  if (!secret) throw new Error('Session secret is not configured (CRM_SESSION_SECRET or CRM_AUTH_TOKEN, at least 16 characters).');
  if (options.role !== undefined && !isRole(options.role)) throw new Error('Invalid session role.');
  if (options.userVersion !== undefined && !validUserVersion(options.userVersion)) throw new Error('Invalid user session version.');
  const iat = Math.floor(now / 1000);
  const payload: SessionPayload = { u: username, iat, exp: iat + SESSION_TTL_SECONDS, sv: sessionVersion() };
  if (options.role !== undefined) payload.r = options.role;
  if (options.userVersion !== undefined) payload.uv = options.userVersion;
  const body = `${TOKEN_VERSION}.${toBase64Url(encoder.encode(JSON.stringify(payload)))}`;
  return `${body}.${await sign(body, secret)}`;
}

/** The session payload when `token` is a valid, unexpired session of the current version; otherwise null. */
export async function verifySessionToken(token: string | null | undefined, now = Date.now()): Promise<SessionPayload | null> {
  const secret = signingSecret();
  if (!secret || !token || token.length > 1024) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return null;
  const expected = await sign(`${parts[0]}.${parts[1]}`, secret);
  if (!constantTimeEqual(parts[2], expected)) return null;
  const raw = fromBase64Url(parts[1]);
  if (!raw) return null;
  let payload: SessionPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw)) as SessionPayload;
  } catch {
    return null;
  }
  const nowSeconds = Math.floor(now / 1000);
  if (
    typeof payload?.u !== 'string' ||
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.exp) ||
    payload.exp <= nowSeconds ||
    payload.exp - payload.iat > SESSION_TTL_SECONDS ||
    payload.iat > nowSeconds + 60 ||
    payload.sv !== sessionVersion() ||
    (payload.r !== undefined && !isRole(payload.r)) ||
    (payload.uv !== undefined && !validUserVersion(payload.uv))
  ) {
    return null;
  }
  return payload;
}

/** The role a verified session acts as. Tokens without a role predate roles and come from the env admin login. */
export function sessionRole(payload: Pick<SessionPayload, 'r'>): Role {
  return payload.r && isRole(payload.r) ? payload.r : 'admin';
}

/**
 * Secure cookies by default in production. CRM_COOKIE_SECURE=false turns it off (only for plain-HTTP
 * setups); CRM_COOKIE_SECURE=true forces it on outside production.
 */
export function cookieSecure(): boolean {
  const flag = (process.env.CRM_COOKIE_SECURE || '').trim().toLowerCase();
  if (flag === 'false') return false;
  if (flag === 'true') return true;
  return process.env.NODE_ENV === 'production';
}

export function cookieOptions(maxAge = SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: cookieSecure(),
    path: '/',
    maxAge,
  };
}

/**
 * Where to go after login. Only a same-site path is allowed: it must start with one "/", contain no
 * backslash or control characters (tab/newline tricks such as "/\evil.com" or "/\t/evil.com"), and still
 * resolve to this site. Anything else becomes "/".
 */
export function safeNextPath(next: unknown): string {
  const value = typeof next === 'string' ? next : '';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return '/';
  try {
    const base = 'http://crm.invalid';
    const url = new URL(value, base);
    if (url.origin !== base) return '/';
    const path = `${url.pathname}${url.search}${url.hash}`;
    // Re-check after normalisation: "/a/../..//evil.com" resolves to "//evil.com", a protocol-relative URL.
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.startsWith('/login')) return '/';
    return path;
  } catch {
    return '/';
  }
}
