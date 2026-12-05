// Named CRM users (table crm_users, migration 002_phase3). Node runtime only.
//
// The env login (CRM_USERNAME / CRM_PASSWORD) stays a built-in admin ("break-glass"): it works before the
// migration ran and when the users table is empty, and no crm_users row may take its username.
// Every change is written to crm_audit_log (area 'users'), best effort: a missing audit table never
// blocks a user change.

import { query } from './db';
import { UserFacingError } from './errors';
import { hashPassword, passwordPolicyError } from './password';
import { isRole, type Role } from './permissions';

export type CrmUser = {
  username: string;
  displayName: string | null;
  role: Role;
  active: boolean;
  sessionVersion: number;
  createdAt: string | null;
  updatedAt: string | null;
  lastLoginAt: string | null;
};

export type LoginUser = CrmUser & { passwordHash: string };

/** What getCurrentUser needs to accept a named session. */
export type UserAuthState = { username: string; role: Role; displayName: string | null; active: boolean; sessionVersion: number };

type UserRow = {
  username: string;
  display_name: string | null;
  role: string;
  active: boolean;
  session_version: number | string;
  created_at: Date | string | null;
  updated_at: Date | string | null;
  last_login_at: Date | string | null;
  password_hash?: string;
};

export const USERS_MIGRATION_MESSAGE =
  'Named users need database migration 002. Run the n8n workflow "DB Migrations v2" first; until then only the env admin (CRM_USERNAME) can sign in.';

const USERNAME_PATTERN = /^[a-z0-9._-]{2,40}$/;
const DISPLAY_NAME_MAX = 80;

// ---------------------------------------------------------------------------------------------------
// Pure helpers

export function envAdminUsername(): string {
  return (process.env.CRM_USERNAME || 'admin').trim() || 'admin';
}

export function normalizeUsername(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

/** Null when `username` (already normalised) can be used for a new user, otherwise the reason. */
export function usernameError(username: string): string | null {
  if (!USERNAME_PATTERN.test(username)) {
    return 'Usernames are 2 to 40 characters: lowercase letters, digits, dot, dash or underscore.';
  }
  const envAdmin = envAdminUsername().toLowerCase();
  // Also the form actorFor() gives the env admin in audit rows ('a b' -> 'crm:a_b'), so a named user can
  // never share its actor.
  const envAdminActorName = envAdmin.replace(/[^a-z0-9._@-]/g, '_').slice(0, 60);
  if (username === envAdmin || username === envAdminActorName) {
    return `"${username}" is the built-in env admin login. Choose another username.`;
  }
  return null;
}

export function normalizeDisplayName(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return value ? value.slice(0, DISPLAY_NAME_MAX) : null;
}

export type NewUserInput = { username: string; displayName: string | null; role: Role; password: string };

/** Validates the create-user form. Returns the cleaned input or the first error. */
export function validateNewUser(input: {
  username: unknown;
  displayName: unknown;
  role: unknown;
  password: unknown;
  passwordConfirm: unknown;
}): { ok: true; value: NewUserInput } | { ok: false; error: string } {
  const username = normalizeUsername(input.username);
  const nameError = usernameError(username);
  if (nameError) return { ok: false, error: nameError };
  if (!isRole(input.role)) return { ok: false, error: 'Choose a role.' };
  const password = typeof input.password === 'string' ? input.password : '';
  if (password !== input.passwordConfirm) return { ok: false, error: 'The two passwords do not match.' };
  const policy = passwordPolicyError(password, username);
  if (policy) return { ok: false, error: policy };
  return { ok: true, value: { username, displayName: normalizeDisplayName(input.displayName), role: input.role, password } };
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toUser(row: UserRow): CrmUser {
  return {
    username: row.username,
    displayName: row.display_name,
    role: isRole(row.role) ? row.role : 'operator',
    active: Boolean(row.active),
    sessionVersion: Number(row.session_version) || 1,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    lastLoginAt: iso(row.last_login_at),
  };
}

function pgCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined;
}

/** True for "relation does not exist" (the migration has not run). */
export function isMissingTableError(error: unknown): boolean {
  return pgCode(error) === '42P01';
}

// ---------------------------------------------------------------------------------------------------
// Table probe

const PROBE_TTL_MS = 60 * 1000;
let probe: { at: number; value: Promise<boolean> } | null = null;

/** Whether crm_users exists (cached for a minute; errors are not cached). */
export function usersTableAvailable(): Promise<boolean> {
  if (probe && Date.now() - probe.at < PROBE_TTL_MS) return probe.value;
  const value = query<{ ok: boolean }>(`SELECT to_regclass('public.crm_users') IS NOT NULL AS ok`).then((rows) => Boolean(rows[0]?.ok));
  probe = { at: Date.now(), value };
  value.catch(() => {
    if (probe?.value === value) probe = null;
  });
  return value;
}

async function requireUsersTable() {
  if (!(await usersTableAvailable())) throw new UserFacingError(USERS_MIGRATION_MESSAGE, 503);
}

// ---------------------------------------------------------------------------------------------------
// Audit (best effort)

async function audit(action: string, username: string, actor: string, details: Record<string, unknown> = {}) {
  try {
    await query(
      `INSERT INTO crm_audit_log (area, entity_id, action, actor, details) VALUES ('users', $1, $2, $3, $4::jsonb)`,
      [username, action, actor, JSON.stringify(details)],
    );
  } catch (error) {
    console.warn(`[crm-users] audit '${action}' for ${username} not written: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---------------------------------------------------------------------------------------------------
// Reads

const COLUMNS = 'username, display_name, role, active, session_version, created_at, updated_at, last_login_at';

export async function listUsers(): Promise<CrmUser[]> {
  await requireUsersTable();
  const rows = await query<UserRow>(`SELECT ${COLUMNS} FROM crm_users ORDER BY active DESC, username ASC`);
  return rows.map(toUser);
}

export async function getUser(username: string): Promise<CrmUser | null> {
  await requireUsersTable();
  const rows = await query<UserRow>(`SELECT ${COLUMNS} FROM crm_users WHERE username = $1`, [normalizeUsername(username)]);
  return rows[0] ? toUser(rows[0]) : null;
}

/**
 * The row the login route checks, or null when there is none. A missing table (migration not run)
 * also gives null, so the env admin can still sign in. Other database errors are thrown.
 */
export async function findLoginUser(username: string): Promise<LoginUser | null> {
  const name = normalizeUsername(username);
  if (!USERNAME_PATTERN.test(name)) return null;
  try {
    const rows = await query<UserRow>(`SELECT ${COLUMNS}, password_hash FROM crm_users WHERE username = $1`, [name]);
    const row = rows[0];
    return row ? { ...toUser(row), passwordHash: String(row.password_hash || '') } : null;
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

/** Active flag, role and session version for a session check; null when the user does not exist. */
export async function getUserAuthState(username: string): Promise<UserAuthState | null> {
  try {
    const rows = await query<UserRow>(`SELECT ${COLUMNS} FROM crm_users WHERE username = $1`, [normalizeUsername(username)]);
    if (!rows[0]) return null;
    const user = toUser(rows[0]);
    return { username: user.username, role: user.role, displayName: user.displayName, active: user.active, sessionVersion: user.sessionVersion };
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------
// Writes. `actor` is actorFor(currentUser), e.g. 'crm:maged'.

function notFound(username: string): never {
  throw new UserFacingError(`User "${username}" does not exist.`, 404);
}

export async function createUser(input: NewUserInput, actor: string): Promise<CrmUser> {
  await requireUsersTable();
  const nameError = usernameError(input.username);
  if (nameError) throw new UserFacingError(nameError);
  const policy = passwordPolicyError(input.password, input.username);
  if (policy) throw new UserFacingError(policy);
  const passwordHash = await hashPassword(input.password);
  try {
    const rows = await query<UserRow>(
      `INSERT INTO crm_users (username, display_name, role, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING ${COLUMNS}`,
      [input.username, input.displayName, input.role, passwordHash],
    );
    await audit('create', input.username, actor, { role: input.role, display_name: input.displayName });
    return toUser(rows[0]);
  } catch (error) {
    if (pgCode(error) === '23505') throw new UserFacingError(`The username "${input.username}" is already taken.`, 409);
    if (pgCode(error) === '23514') throw new UserFacingError('The username or role is not allowed.');
    throw error;
  }
}

/**
 * Changes role and/or display name. A role change also bumps session_version, so the user's open
 * sessions (which carry the old role) end and the next sign-in gets the new role.
 */
export async function updateUser(
  username: string,
  changes: { role?: Role; displayName?: string | null },
  actor: string,
): Promise<CrmUser & { roleChanged: boolean }> {
  const before = await getUser(username);
  if (!before) notFound(username);
  const role = changes.role ?? before.role;
  if (!isRole(role)) throw new UserFacingError('Choose a role.');
  const displayName = changes.displayName === undefined ? before.displayName : changes.displayName;
  const roleChanged = role !== before.role;
  const rows = await query<UserRow>(
    `UPDATE crm_users
        SET role = $2,
            display_name = $3,
            session_version = session_version + CASE WHEN $4::boolean THEN 1 ELSE 0 END,
            updated_at = now()
      WHERE username = $1
      RETURNING ${COLUMNS}`,
    [before.username, role, displayName, roleChanged],
  );
  if (!rows[0]) notFound(username);
  await audit('update', before.username, actor, {
    ...(roleChanged ? { role: { from: before.role, to: role } } : {}),
    ...(displayName !== before.displayName ? { display_name: { from: before.displayName, to: displayName } } : {}),
  });
  return { ...toUser(rows[0]), roleChanged };
}

/** Sets a new password and ends the user's open sessions. */
export async function resetPassword(username: string, password: string, actor: string): Promise<void> {
  await requireUsersTable();
  const name = normalizeUsername(username);
  const policy = passwordPolicyError(password, name);
  if (policy) throw new UserFacingError(policy);
  const passwordHash = await hashPassword(password);
  const rows = await query<{ username: string }>(
    `UPDATE crm_users SET password_hash = $2, session_version = session_version + 1, updated_at = now()
      WHERE username = $1 RETURNING username`,
    [name, passwordHash],
  );
  if (!rows[0]) notFound(name);
  await audit('reset_password', name, actor);
}

/** Disables (ends the open sessions too) or enables a user. */
export async function setUserActive(username: string, active: boolean, actor: string): Promise<void> {
  await requireUsersTable();
  const name = normalizeUsername(username);
  const rows = await query<{ username: string }>(
    `UPDATE crm_users
        SET active = $2,
            session_version = session_version + CASE WHEN $2::boolean THEN 0 ELSE 1 END,
            updated_at = now()
      WHERE username = $1 RETURNING username`,
    [name, active],
  );
  if (!rows[0]) notFound(name);
  await audit(active ? 'enable' : 'disable', name, actor);
}

/** "Sign out everywhere": every open session of this user stops working. */
export async function bumpSessionVersion(username: string, actor: string): Promise<void> {
  await requireUsersTable();
  const name = normalizeUsername(username);
  const rows = await query<{ username: string }>(
    `UPDATE crm_users SET session_version = session_version + 1, updated_at = now() WHERE username = $1 RETURNING username`,
    [name],
  );
  if (!rows[0]) notFound(name);
  await audit('sign_out_everywhere', name, actor);
}

/** Best effort: a failed write never blocks the sign-in. */
export async function recordLogin(username: string): Promise<void> {
  try {
    await query(`UPDATE crm_users SET last_login_at = now() WHERE username = $1`, [normalizeUsername(username)]);
  } catch (error) {
    console.warn(`[crm-users] last_login_at not recorded: ${error instanceof Error ? error.message : String(error)}`);
  }
}
