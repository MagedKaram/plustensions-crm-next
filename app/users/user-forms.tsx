'use client';

import { Fragment, useActionState, useId } from 'react';
import { isRole, ROLE_LABELS, ROLES, type Role } from '@/lib/permissions';
import {
  createUserAction,
  resetPasswordAction,
  setActiveAction,
  signOutEverywhereAction,
  updateUserAction,
} from './actions';
import type { UserFormResult } from './form-state';

type Action = (prev: UserFormResult | null, formData: FormData) => Promise<UserFormResult>;

const ROLE_HINTS: Record<Role, string> = {
  admin: 'Everything, including deletes and user management.',
  operator: 'Customer invoices day to day: resend, snooze, mark paid, accountant hand-off.',
  accountant: 'Goods, expenses, reports, P&L, exports and period locks; reads customer invoices.',
};

function Result({ state }: { state: UserFormResult | null }) {
  // The live regions stay mounted so screen readers announce the text when it appears.
  return (
    <>
      <div role="status" aria-live="polite">
        {state?.ok && state.message ? <p className="form-ok">{state.message}</p> : null}
      </div>
      <div role="alert">{state && !state.ok ? <p className="form-error">{state.error}</p> : null}</div>
    </>
  );
}

function useForm(action: Action) {
  return useActionState<UserFormResult | null, FormData>(action, null);
}

/** The role sent back with an error result, if it is a valid role. */
function keptRole(state: UserFormResult | null): Role | undefined {
  const role = state?.values?.role;
  return role && isRole(role) ? role : undefined;
}

function RoleSelect({ id, defaultValue, disabled }: { id: string; defaultValue?: Role; disabled?: boolean }) {
  const hintId = `${id}-hint`;
  return (
    <div className="field">
      <label htmlFor={id}>Role</label>
      <select id={id} name="role" defaultValue={defaultValue ?? ''} required disabled={disabled} aria-describedby={hintId}>
        {defaultValue ? null : (
          <option value="" disabled>
            Choose a role
          </option>
        )}
        {ROLES.map((role) => (
          <option key={role} value={role}>
            {ROLE_LABELS[role]}
          </option>
        ))}
      </select>
      <span className="hint" id={hintId}>
        {ROLES.map((role) => `${ROLE_LABELS[role]}: ${ROLE_HINTS[role]}`).join(' ')}
      </span>
    </div>
  );
}

function PasswordFields({ idPrefix, label }: { idPrefix: string; label: string }) {
  return (
    <div className="form-grid">
      <div className="field">
        <label htmlFor={`${idPrefix}-password`}>{label}</label>
        <input
          id={`${idPrefix}-password`}
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={10}
          required
          aria-describedby={`${idPrefix}-password-hint`}
        />
        <span className="hint" id={`${idPrefix}-password-hint`}>
          At least 10 characters, not the username.
        </span>
      </div>
      <div className="field">
        <label htmlFor={`${idPrefix}-password2`}>Repeat the password</label>
        <input id={`${idPrefix}-password2`} name="password_confirm" type="password" autoComplete="new-password" minLength={10} required />
      </div>
    </div>
  );
}

export function CreateUserForm() {
  const [state, formAction, pending] = useForm(createUserAction);
  const id = useId();
  return (
    <form action={formAction} aria-describedby={`${id}-desc`}>
      <p className="muted" id={`${id}-desc`} style={{ marginBottom: 14 }}>
        Usernames are lowercase (letters, digits, dot, dash, underscore). Give the person their initial password in
        person or by phone, and ask them to tell you if they want it changed.
      </p>
      <Result state={state} />
      {/* A new key per error result remounts the fields with the typed values (React resets the form). */}
      <Fragment key={state?.formKey ?? 'initial'}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor={`${id}-username`}>Username</label>
            <input
              id={`${id}-username`}
              name="username"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              defaultValue={state?.values?.username}
              pattern="[a-zA-Z0-9._\-]{2,40}"
              required
            />
          </div>
          <div className="field">
            <label htmlFor={`${id}-display`}>Display name</label>
            <input id={`${id}-display`} name="display_name" autoComplete="off" maxLength={80} defaultValue={state?.values?.display_name} />
          </div>
        </div>
        <RoleSelect id={`${id}-role`} defaultValue={keptRole(state)} />
        <PasswordFields idPrefix={`${id}-new`} label="Initial password" />
      </Fragment>
      <button className="btn" type="submit" disabled={pending}>
        {pending ? 'Creating…' : 'Create user'}
      </button>
    </form>
  );
}

export function EditUserForm({
  username,
  displayName,
  role,
  isSelf,
}: {
  username: string;
  displayName: string | null;
  role: Role;
  isSelf: boolean;
}) {
  const [state, formAction, pending] = useForm(updateUserAction);
  const id = useId();
  return (
    <form action={formAction}>
      <Result state={state} />
      <input type="hidden" name="username" value={username} />
      <Fragment key={state?.formKey ?? 'initial'}>
        <div className="field">
          <label htmlFor={`${id}-display`}>Display name</label>
          <input
            id={`${id}-display`}
            name="display_name"
            defaultValue={state?.values?.display_name ?? displayName ?? ''}
            maxLength={80}
            autoComplete="off"
          />
        </div>
        {isSelf ? (
          <>
            <input type="hidden" name="role" value={role} />
            <p className="hint" style={{ marginBottom: 14 }}>
              Role: {ROLE_LABELS[role]}. You cannot change your own role.
            </p>
          </>
        ) : (
          <RoleSelect id={`${id}-role`} defaultValue={keptRole(state) ?? role} />
        )}
      </Fragment>
      <button className="btn" type="submit" disabled={pending}>
        {pending ? 'Saving…' : 'Save changes'}
      </button>
    </form>
  );
}

export function ResetPasswordForm({ username, isSelf }: { username: string; isSelf: boolean }) {
  const [state, formAction, pending] = useForm(resetPasswordAction);
  const id = useId();
  return (
    <form action={formAction}>
      <Result state={state} />
      <input type="hidden" name="username" value={username} />
      <PasswordFields idPrefix={`${id}-reset`} label="New password" />
      <p className="hint" style={{ marginBottom: 14 }}>
        {isSelf
          ? 'Changing your own password ends your sessions, including this one.'
          : 'This also signs the user out everywhere.'}
      </p>
      <button className="btn" type="submit" disabled={pending}>
        {pending ? 'Saving…' : 'Set new password'}
      </button>
    </form>
  );
}

function confirmSubmit(message: string) {
  return (event: React.FormEvent<HTMLFormElement>) => {
    if (!window.confirm(message)) event.preventDefault();
  };
}

export function ActiveToggleForm({ username, active, isSelf }: { username: string; active: boolean; isSelf: boolean }) {
  const [state, formAction, pending] = useForm(setActiveAction);
  if (isSelf && active) {
    return <p className="hint">You cannot disable your own account.</p>;
  }
  return (
    <form
      action={formAction}
      onSubmit={active ? confirmSubmit(`Disable "${username}"? They are signed out and cannot sign in until enabled again.`) : undefined}
    >
      <Result state={state} />
      <input type="hidden" name="username" value={username} />
      <input type="hidden" name="active" value={active ? 'false' : 'true'} />
      <button className={active ? 'btn danger' : 'btn success'} type="submit" disabled={pending}>
        {active ? `Disable ${username}` : `Enable ${username}`}
      </button>
    </form>
  );
}

export function SignOutEverywhereForm({ username, isSelf }: { username: string; isSelf: boolean }) {
  const [state, formAction, pending] = useForm(signOutEverywhereAction);
  return (
    <form
      action={formAction}
      onSubmit={confirmSubmit(
        isSelf ? 'End all your sessions, including this one?' : `End every open session of "${username}"?`,
      )}
    >
      <Result state={state} />
      <input type="hidden" name="username" value={username} />
      <button className="btn ghost" type="submit" disabled={pending}>
        {pending ? 'Signing out…' : `Sign out ${username} everywhere`}
      </button>
    </form>
  );
}
