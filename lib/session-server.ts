import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE, sessionRole, verifySessionToken, type SessionPayload } from './session';
import { UserFacingError } from './errors';
import { can, type Permission, type Role } from './permissions';
import { getUserAuthState, type UserAuthState } from './users';

export type CurrentUser = {
  username: string;
  role: Role;
  /** Shown in the shell; null for the env admin and for users without one. */
  displayName?: string | null;
  /** 'env' = the CRM_USERNAME / CRM_PASSWORD break-glass admin, 'db' = a crm_users row. */
  source?: 'env' | 'db';
};

// Named sessions are re-checked against crm_users at most every 30 s per username, so disabling a user
// or "Sign out everywhere" takes effect within 30 s on every server action, route handler and page.
const AUTH_CACHE_TTL_MS = 30 * 1000;
const authCache = new Map<string, { at: number; value: Promise<UserAuthState | null> }>();

function cachedAuthState(username: string, now = Date.now()): Promise<UserAuthState | null> {
  const hit = authCache.get(username);
  if (hit && now - hit.at < AUTH_CACHE_TTL_MS) return hit.value;
  const value = getUserAuthState(username);
  authCache.set(username, { at: now, value });
  value.catch(() => {
    if (authCache.get(username)?.value === value) authCache.delete(username);
  });
  if (authCache.size > 500) {
    for (const [key, entry] of authCache) if (now - entry.at >= AUTH_CACHE_TTL_MS) authCache.delete(key);
  }
  return value;
}

/** Drops the cached state of one user (or all), e.g. right after it was changed in this process. */
export function invalidateUserSessionCache(username?: string) {
  if (username) authCache.delete(username);
  else authCache.clear();
}

/**
 * The user for a verified session payload, or null when it is no longer valid. Tokens without uv come
 * from the env admin login and need no database. Named users must still exist, be active, and have the
 * same session_version as the token. A database error fails closed (null).
 */
export async function userFromSession(session: SessionPayload): Promise<CurrentUser | null> {
  if (session.uv === undefined) {
    return { username: session.u, role: sessionRole(session), displayName: null, source: 'env' };
  }
  let state: UserAuthState | null;
  try {
    state = await cachedAuthState(session.u);
  } catch (error) {
    console.error(`[crm-session] user check failed for ${session.u}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
  if (!state || !state.active || state.sessionVersion !== session.uv) return null;
  return { username: state.username, role: state.role, displayName: state.displayName, source: 'db' };
}

/**
 * The signed-in user from the session cookie, or null. Sessions created before roles existed
 * (no role in the token) belong to the env admin login, so they count as admin.
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const store = await cookies();
  const session = await verifySessionToken(store.get(SESSION_COOKIE)?.value);
  if (!session) return null;
  return userFromSession(session);
}

/**
 * Defence in depth for server actions and server components: the middleware already blocks
 * requests without a valid session, but a server action re-checks it here before it changes data.
 * Throws UserFacingError('Your session has expired. Sign in again.', 401) when the session is missing or invalid.
 */
export async function assertSession(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) throw new UserFacingError('Your session has expired. Sign in again.', 401);
  return user;
}

/**
 * For server-rendered PAGES (not actions or route handlers): like requirePermission, but redirects
 * instead of throwing, so a signed-out, disabled or signed-out-everywhere user lands on /login and a
 * role without the permission lands on /?denied=1 (instead of the error page). Call it outside any
 * try/catch: redirect() works by throwing.
 */
export async function requirePagePermission(permission: Permission, nextPath?: string): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect(nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : '/login');
  if (!can(user.role, permission)) redirect('/?denied=1');
  return user;
}

/** Like assertSession, and also refuses (403) when the user's role lacks the permission. */
export async function requirePermission(permission: Permission): Promise<CurrentUser> {
  const user = await assertSession();
  if (!can(user.role, permission)) {
    throw new UserFacingError('You do not have permission to do this.', 403);
  }
  return user;
}

/**
 * 'crm:<username>' for audit rows and n8n calls. The n8n flows accept only
 * /^crm:[A-Za-z0-9._@-]{1,60}$/ (reminder v9 refuses any other actor), so a username with other
 * characters (possible only for the env admin: CRM_USERNAME is free text) has them replaced by '_'
 * and is cut to 60 characters. Named users already match (crm_users CHECK constraint).
 */
export function actorFor(user: CurrentUser | null | undefined): string {
  if (!user) return 'crm';
  const name = String(user.username).replace(/[^A-Za-z0-9._@-]/g, '_').slice(0, 60);
  return name ? `crm:${name}` : 'crm';
}
