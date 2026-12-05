import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, cookieOptions, createSessionToken, isSessionConfigured, safeNextPath } from '@/lib/session';
import { clientIp, ipRetryAfterSeconds, recordSuccess, reserveAttempt, usernameDelayMs } from '@/lib/login-limit';
import { dummyPasswordCheck, safeEqual, verifyPassword } from '@/lib/password';
import { envAdminUsername, findLoginUser, recordLogin, type LoginUser } from '@/lib/users';
import type { Role } from '@/lib/permissions';

export const runtime = 'nodejs';

type Result = 'success' | 'failed' | 'blocked' | 'misconfigured' | 'unavailable' | 'rejected';

/** Largest accepted request body. A real login body is well under 1 KB. */
const MAX_LOGIN_BODY_BYTES = 16 * 1024;
/** Longer usernames / passwords are refused before any rate-limit state is touched (bounded memory). */
const MAX_USERNAME_LENGTH = 128;
const MAX_PASSWORD_LENGTH = 1024;
// An over-long username or password answers after a fixed wait instead of a scrypt run: these attempts
// are not counted (nothing is stored for them), so they must not cost CPU or memory either.
const OVERSIZE_DELAY_MS = 150;

function logAttempt(result: Result, ip: string, username: string, extra: Record<string, string> = {}) {
  console.info(JSON.stringify({ event: 'crm_login', result, ip, username: username.slice(0, 64), ...extra, at: new Date().toISOString() }));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const tooLarge = () => NextResponse.json({ error: 'Request is too large.' }, { status: 413 });

/**
 * Reads the body as text, at most MAX_LOGIN_BODY_BYTES; null when it is larger. Checks Content-Length first
 * and also caps the stream, so a chunked body without that header cannot make the route buffer megabytes.
 */
async function readLimitedBody(request: NextRequest): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_LOGIN_BODY_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_LOGIN_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The env admin password, or '' when it is missing or still the .env.example placeholder ("change-this-password"). */
function envAdminPassword(): string {
  const value = process.env.CRM_PASSWORD || '';
  return value && !/^change-this/i.test(value) ? value : '';
}

export async function POST(request: NextRequest) {
  const raw = await readLimitedBody(request).catch(() => '');
  if (raw === null) return tooLarge();
  let body: { username?: string; password?: string; next?: string } = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') body = parsed as typeof body;
  } catch {
    body = {};
  }

  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const safeNext = safeNextPath(body.next);
  const ip = clientIp(request.headers);

  const retryAfter = ipRetryAfterSeconds(ip);
  if (retryAfter > 0) {
    logAttempt('blocked', ip, username);
    return NextResponse.json(
      { error: `Too many failed sign-in attempts. Try again in ${Math.ceil(retryAfter / 60)} minutes.` },
      { status: 429, headers: { 'Retry-After': String(retryAfter) } },
    );
  }

  if (!isSessionConfigured()) {
    logAttempt('misconfigured', ip, username);
    return NextResponse.json(
      { error: 'Server auth is not configured (CRM_SESSION_SECRET or CRM_AUTH_TOKEN of at least 16 characters).' },
      { status: 500 },
    );
  }

  // An over-long username or password can never be right: refuse it with the same 401 as a wrong password,
  // before any rate-limit reservation, so no attacker-sized key is ever stored.
  if (username.length > MAX_USERNAME_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    await sleep(OVERSIZE_DELAY_MS + usernameDelayMs(username));
    logAttempt('rejected', ip, username, { reason: 'too_long' });
    return NextResponse.json({ error: 'Username or password is incorrect.' }, { status: 401 });
  }

  // Count the attempt as a failure now, in the same synchronous step as the block check above (no await in
  // between), so a burst of parallel requests cannot all pass the limit. A correct login gives it back below.
  const delay = usernameDelayMs(username);
  reserveAttempt(ip, username);
  if (delay) await sleep(delay);

  // 1. A named user (crm_users) with this username. A missing table (migration 002 not run) means none.
  // When the database is down, every username goes through the env admin check below (same scrypt cost)
  // and every failure gets the same 503, so neither the status nor the timing reveals the env admin
  // username. Only fully correct env admin credentials get in (break-glass).
  let row: LoginUser | null = null;
  let databaseDown = false;
  try {
    row = await findLoginUser(username);
  } catch (error) {
    databaseDown = true;
    logAttempt('unavailable', ip, username, { reason: error instanceof Error ? error.name : 'error' });
  }

  let ok = false;
  let role: Role = 'admin';
  let userVersion: number | undefined;
  let sessionUsername = username;

  if (row) {
    // Always run the hash check, also for a disabled account, so the answer time does not reveal it.
    const passwordOk = await verifyPassword(password, row.passwordHash);
    ok = passwordOk && row.active;
    role = row.role;
    userVersion = row.sessionVersion;
    sessionUsername = row.username;
  } else {
    // 2. The env admin (CRM_USERNAME / CRM_PASSWORD). One scrypt run of the same cost as a named user's
    // check, so an unknown username answers as slowly as a wrong password (no user enumeration).
    await dummyPasswordCheck(password);
    const expectedUsername = envAdminUsername();
    const expectedPassword = envAdminPassword();
    // Evaluate both comparisons so the timing does not reveal which one failed.
    const userOk = safeEqual(username, expectedUsername);
    const passOk = safeEqual(password, expectedPassword || '\u0000not-configured');
    ok = Boolean(expectedPassword) && userOk && passOk;
    sessionUsername = expectedUsername;
    if (!expectedPassword && userOk) logAttempt('misconfigured', ip, username, { reason: 'CRM_PASSWORD missing' });
  }

  if (!ok) {
    logAttempt('failed', ip, username);
    if (databaseDown) {
      return NextResponse.json({ error: 'Sign-in is temporarily unavailable. Try again in a minute.' }, { status: 503 });
    }
    return NextResponse.json({ error: 'Username or password is incorrect.' }, { status: 401 });
  }

  recordSuccess(ip, username);
  logAttempt('success', ip, username, { role, kind: row ? 'user' : 'env_admin' });
  if (row) await recordLogin(row.username);
  const response = NextResponse.json({ ok: true, next: safeNext });
  const token = await createSessionToken(sessionUsername, Date.now(), { role, userVersion });
  response.cookies.set(SESSION_COOKIE, token, cookieOptions());
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
