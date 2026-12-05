'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { actionOk, runAction, type ActionResult } from '@/lib/action-result';
import { UserFacingError } from '@/lib/errors';
import { isRole } from '@/lib/permissions';
import { actorFor, invalidateUserSessionCache, requirePermission, type CurrentUser } from '@/lib/session-server';
import {
  bumpSessionVersion,
  createUser,
  normalizeDisplayName,
  normalizeUsername,
  resetPassword,
  setUserActive,
  updateUser,
  validateNewUser,
} from '@/lib/users';
import { keepValues, type UserFormResult } from './form-state';

const field = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
};

function isSelf(user: CurrentUser, username: string) {
  return user.source !== 'env' && user.username === username;
}

function refresh(username?: string) {
  if (username) invalidateUserSessionCache(username);
  revalidatePath('/users');
  if (username) revalidatePath(`/users/${encodeURIComponent(username)}`);
}

export async function createUserAction(_prev: UserFormResult | null, formData: FormData): Promise<UserFormResult> {
  const typed = { username: field(formData, 'username'), display_name: field(formData, 'display_name'), role: field(formData, 'role') };
  const result = await runAction(
    async () => {
      const user = await requirePermission('users.manage');
      const checked = validateNewUser({
        username: typed.username,
        displayName: typed.display_name,
        role: typed.role,
        password: field(formData, 'password'),
        passwordConfirm: field(formData, 'password_confirm'),
      });
      if (!checked.ok) return { ok: false, error: checked.error };
      const created = await createUser(checked.value, actorFor(user));
      refresh(created.username);
      return actionOk(`User "${created.username}" was created. They can sign in now.`);
    },
    'The user could not be created',
    'users.create',
  );
  return keepValues(result, typed, randomUUID());
}

export async function updateUserAction(_prev: UserFormResult | null, formData: FormData): Promise<UserFormResult> {
  const typed = { display_name: field(formData, 'display_name'), role: field(formData, 'role') };
  const result = await runAction(
    async () => {
      const user = await requirePermission('users.manage');
      const username = normalizeUsername(field(formData, 'username'));
      const role = field(formData, 'role');
      if (!isRole(role)) throw new UserFacingError('Choose a role.');
      if (isSelf(user, username) && role !== user.role) {
        throw new UserFacingError('You cannot change your own role. Ask another admin.');
      }
      const updated = await updateUser(username, { role, displayName: normalizeDisplayName(field(formData, 'display_name')) }, actorFor(user));
      refresh(username);
      return actionOk(
        updated.roleChanged ? 'Saved. The new role applies from the next sign-in; open sessions of this user were ended.' : 'Saved.',
      );
    },
    'The user could not be saved',
    'users.update',
  );
  return keepValues(result, typed, randomUUID());
}

export async function resetPasswordAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(
    async () => {
      const user = await requirePermission('users.manage');
      const username = normalizeUsername(field(formData, 'username'));
      const password = field(formData, 'password');
      if (password !== field(formData, 'password_confirm')) throw new UserFacingError('The two passwords do not match.');
      await resetPassword(username, password, actorFor(user));
      refresh(username);
      return actionOk(
        isSelf(user, username)
          ? 'Your password was changed. Sign in again with the new password.'
          : 'The password was changed and the user was signed out everywhere.',
      );
    },
    'The password could not be changed',
    'users.reset_password',
  );
}

export async function setActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(
    async () => {
      const user = await requirePermission('users.manage');
      const username = normalizeUsername(field(formData, 'username'));
      const active = field(formData, 'active') === 'true';
      if (!active && isSelf(user, username)) throw new UserFacingError('You cannot disable your own account.');
      await setUserActive(username, active, actorFor(user));
      refresh(username);
      return actionOk(active ? `"${username}" can sign in again.` : `"${username}" was disabled and signed out everywhere.`);
    },
    'The user could not be changed',
    'users.set_active',
  );
}

export async function signOutEverywhereAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(
    async () => {
      const user = await requirePermission('users.manage');
      const username = normalizeUsername(field(formData, 'username'));
      await bumpSessionVersion(username, actorFor(user));
      refresh(username);
      return actionOk(
        isSelf(user, username)
          ? 'All your sessions were ended, including this one. Sign in again.'
          : `Every open session of "${username}" was ended (within 30 seconds).`,
      );
    },
    'The sessions could not be ended',
    'users.sign_out_everywhere',
  );
}
