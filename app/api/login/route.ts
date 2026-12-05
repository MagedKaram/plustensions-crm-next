import { createHash, timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE, cookieOptions, createSessionToken, isSessionConfigured, safeNextPath } from '@/lib/session';
import { clientIp, ipRetryAfterSeconds, recordSuccess, reserveAttempt, usernameDelayMs } from '@/lib/login-limit';

/** Constant-time comparison of two strings of any length (compares SHA-256 digests). */
function safeEqual(a: string, b: string) {
  const left = createHash('sha256').update(a, 'utf8').digest();
  const right = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(left, right);
}

function logAttempt(result: 'success' | 'failed' | 'blocked' | 'misconfigured', ip: string, username: string) {
  console.info(JSON.stringify({ event: 'crm_login', result, ip, username: username.slice(0, 64), at: new Date().toISOString() }));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function POST(request: NextRequest) {
  let body: { username?: string; password?: string; next?: string } = {};
  try {
    body = await request.json();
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

  const expectedUsername = process.env.CRM_USERNAME || 'admin';
  const expectedPassword = process.env.CRM_PASSWORD;

  // The .env.example placeholder ("change-this-password") is treated as not configured.
  if (!expectedPassword || /^change-this/i.test(expectedPassword) || !isSessionConfigured()) {
    logAttempt('misconfigured', ip, username);
    return NextResponse.json(
      { error: 'Server auth is not configured (CRM_PASSWORD, and CRM_SESSION_SECRET or CRM_AUTH_TOKEN of at least 16 characters).' },
      { status: 500 },
    );
  }

  // Count the attempt as a failure now, in the same synchronous step as the block check above (no await in
  // between), so a burst of parallel requests cannot all pass the limit. A correct login clears it below.
  const delay = usernameDelayMs(username);
  reserveAttempt(ip, username);
  if (delay) await sleep(delay);

  // Evaluate both comparisons so the timing does not reveal which one failed.
  const userOk = safeEqual(username, expectedUsername);
  const passOk = safeEqual(password, expectedPassword);
  if (!(userOk && passOk)) {
    logAttempt('failed', ip, username);
    return NextResponse.json({ error: 'Username or password is incorrect.' }, { status: 401 });
  }

  recordSuccess(ip, username);
  logAttempt('success', ip, username);
  const response = NextResponse.json({ ok: true, next: safeNext });
  response.cookies.set(SESSION_COOKIE, await createSessionToken(expectedUsername), cookieOptions());
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
