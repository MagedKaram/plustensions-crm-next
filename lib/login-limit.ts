// In-memory login throttle. The CRM runs as one container, so a per-process map is enough; it resets on
// restart, which only ever makes the limit more lenient.
//
// - Per client IP: after 10 failed attempts in 15 minutes the IP gets 429 until the window has passed.
// - Per username: each recent failure adds a small delay (max 2 s), which slows a distributed guess
//   without letting anyone lock the admin out.
// - Across all IPs: after 50 failures in the window every attempt waits a little longer (max 3 s), so
//   rotating source addresses does not give unlimited fast guesses. It only delays, never blocks.
//
// An attempt is counted as a failure BEFORE the password is checked (reserveAttempt) and cleared on
// success, so a burst of parallel requests cannot all slip past the limit before any failure is recorded.

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_IP = 10;
const GLOBAL_SOFT_LIMIT = 50;
const MAX_TRACKED_KEYS = 5000;

type Entry = { failures: number; windowStart: number };
const byIp = new Map<string, Entry>();
const byUser = new Map<string, Entry>();
const GLOBAL_KEY = '*';
const overall = new Map<string, Entry>();

function current(map: Map<string, Entry>, key: string, now: number): Entry | undefined {
  const entry = map.get(key);
  if (entry && now - entry.windowStart >= WINDOW_MS) {
    map.delete(key);
    return undefined;
  }
  return entry;
}

function prune(map: Map<string, Entry>, now: number) {
  if (map.size < MAX_TRACKED_KEYS) return;
  for (const [key, entry] of map) if (now - entry.windowStart >= WINDOW_MS) map.delete(key);
  // Still too many distinct keys (spray from many IPs): drop the oldest half.
  if (map.size >= MAX_TRACKED_KEYS) {
    const oldest = [...map.entries()].sort((a, b) => a[1].windowStart - b[1].windowStart);
    for (const [key] of oldest.slice(0, Math.floor(oldest.length / 2))) map.delete(key);
  }
}

/** Seconds until this IP may try again, or 0 when it is not blocked. */
export function ipRetryAfterSeconds(ip: string, now = Date.now()): number {
  const entry = current(byIp, ip, now);
  if (!entry || entry.failures < MAX_FAILURES_PER_IP) return 0;
  return Math.max(1, Math.ceil((entry.windowStart + WINDOW_MS - now) / 1000));
}

/**
 * Delay in ms to apply before answering a login attempt for this username: the per-username delay plus
 * the global one once many failures came from anywhere.
 */
export function usernameDelayMs(username: string, now = Date.now()): number {
  const entry = current(byUser, username.toLowerCase(), now);
  const perUser = entry ? Math.min(2000, entry.failures * 200) : 0;
  const all = current(overall, GLOBAL_KEY, now);
  const extra = all && all.failures > GLOBAL_SOFT_LIMIT ? Math.min(3000, (all.failures - GLOBAL_SOFT_LIMIT) * 100) : 0;
  return perUser + extra;
}

/**
 * Count this attempt as a failure up front. Call it synchronously right after the block check (no await in
 * between), then call recordSuccess() when the password turns out to be right.
 */
export function reserveAttempt(ip: string, username: string, now = Date.now()) {
  for (const [map, key] of [[byIp, ip], [byUser, username.toLowerCase()], [overall, GLOBAL_KEY]] as const) {
    prune(map, now);
    const entry = current(map, key, now);
    if (entry) entry.failures += 1;
    else map.set(key, { failures: 1, windowStart: now });
  }
}

/** Undo this attempt's reservation and clear the IP and username counters after a correct login. */
export function recordSuccess(ip: string, username: string, now = Date.now()) {
  byIp.delete(ip);
  byUser.delete(username.toLowerCase());
  const all = current(overall, GLOBAL_KEY, now);
  if (all && all.failures > 0) all.failures -= 1;
}

/**
 * The client IP as seen by the reverse proxy (Coolify: Traefik or Caddy). Both append the address they
 * saw to X-Forwarded-For, so the LAST entry is trustworthy (earlier entries can be forged by the client).
 * X-Real-IP is only used when CRM_TRUST_X_REAL_IP=1: Caddy passes a client-supplied X-Real-IP through,
 * which would let an attacker pick a fresh IP for every guess.
 */
export function clientIp(headers: Headers): string {
  if (process.env.CRM_TRUST_X_REAL_IP === '1') {
    const real = headers.get('x-real-ip')?.trim();
    if (real) return real;
  }
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return 'unknown';
}
