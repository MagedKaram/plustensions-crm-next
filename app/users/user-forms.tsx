'use client';

import { Fragment, useActionState, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { UI } from '../components/NavIcon';
import { Dialog } from '../components/invoices/Dialog';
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
  accountant: 'Goods, expenses, reports, profit and loss, exports and closing quarters. Can read customer invoices.',
};

/** Id of the "Add a user" panel on /users; the "Add user" buttons open it. */
export const ADD_USER_ID = 'add-user';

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
      <span className="hint pt-admin-roles" id={hintId}>
        {ROLES.map((role) => (
          <span key={role}>
            <b>{ROLE_LABELS[role]}:</b> {ROLE_HINTS[role]}
          </span>
        ))}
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

/**
 * "Add user" button for the page header and the empty state. Without JavaScript it is a plain link to the
 * "Add a user" panel; with JavaScript it also opens that panel and puts the cursor in the first field.
 */
export function AddUserButton({ className = 'btn' }: { className?: string }) {
  function open(event: MouseEvent<HTMLAnchorElement>) {
    const panel = document.getElementById(ADD_USER_ID);
    if (!(panel instanceof HTMLDetailsElement)) return;
    event.preventDefault();
    panel.open = true;
    panel.querySelector<HTMLInputElement>('input:not([type="hidden"])')?.focus({ preventScroll: true });
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  return (
    <a className={className} href={`#${ADD_USER_ID}`} onClick={open}>
      {UI.plus}
      Add user
    </a>
  );
}

/**
 * The create form in a panel that opens and closes (a native <details>, so it also works without
 * JavaScript). It starts open when there are no users yet, and opens again whenever the form returns a
 * result, so the success or error message is never hidden in a closed panel.
 */
export function CreateUserPanel({ startOpen = false }: { startOpen?: boolean }) {
  const [state, formAction, pending] = useForm(createUserAction);
  const [open, setOpen] = useState(startOpen || state !== null);
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state) setOpen(true);
  }
  const id = useId();
  return (
    <>
      {/* The heading sits outside <summary>: some screen readers flatten a heading inside the disclosure button. */}
      <h2 className="visually-hidden">Add a user</h2>
      <details
        id={ADD_USER_ID}
        className="panel pt-admin-add"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary aria-describedby={`${id}-sub`}>
          <span className="pt-admin-add-title">Add a user</span>
          <span className="panel-sub" id={`${id}-sub`} aria-hidden="true">A username, a role and a first password.</span>
          <span className="pt-admin-chevron" aria-hidden="true" />
        </summary>
        <form action={formAction} aria-describedby={`${id}-desc`} className="pt-admin-form">
          <p className="hint pt-admin-intro" id={`${id}-desc`}>
            Usernames are lowercase: letters, digits, dot, dash and underscore. Give the person their first password in
            person or by phone.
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
                <label htmlFor={`${id}-display`}>
                  Display name <span className="pt-admin-optional">(optional)</span>
                </label>
                <input id={`${id}-display`} name="display_name" autoComplete="off" maxLength={80} defaultValue={state?.values?.display_name} />
              </div>
            </div>
            <RoleSelect id={`${id}-role`} defaultValue={keptRole(state)} />
            <PasswordFields idPrefix={`${id}-new`} label="First password" />
          </Fragment>
          <div className="btn-row">
            <button className="btn" type="submit" disabled={pending} aria-busy={pending || undefined}>
              Create user
            </button>
          </div>
        </form>
      </details>
    </>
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
    <form action={formAction} className="pt-admin-form">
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
          <span className="hint">Shown in the menu. Leave empty to use the username.</span>
        </div>
        {isSelf ? (
          <div className="field">
            <input type="hidden" name="role" value={role} />
            <span className="pt-admin-label">Role</span>
            <p className="pt-admin-static">{ROLE_LABELS[role]}</p>
            <span className="hint">You cannot change your own role. Ask another admin.</span>
          </div>
        ) : (
          <RoleSelect id={`${id}-role`} defaultValue={keptRole(state) ?? role} />
        )}
      </Fragment>
      <div className="btn-row">
        <button className="btn" type="submit" disabled={pending} aria-busy={pending || undefined}>
          Save changes
        </button>
      </div>
    </form>
  );
}

export function ResetPasswordForm({ username, isSelf }: { username: string; isSelf: boolean }) {
  const [state, formAction, pending] = useForm(resetPasswordAction);
  const id = useId();
  return (
    <form action={formAction} className="pt-admin-form">
      <Result state={state} />
      <input type="hidden" name="username" value={username} />
      <PasswordFields idPrefix={`${id}-reset`} label="New password" />
      <div className="btn-row">
        <button className="btn ghost" type="submit" disabled={pending} aria-busy={pending || undefined}>
          Set new password
        </button>
        <span className="hint pt-admin-inline-hint">
          {isSelf
            ? 'This ends your sessions, including this one.'
            : 'This also signs the user out everywhere.'}
        </span>
      </div>
    </form>
  );
}

/**
 * A server-action form that asks first. Submitting opens a confirm dialog; Confirm submits the form for
 * real. Without JavaScript the form submits straight away, as before.
 */
function ConfirmingForm({
  formAction,
  title,
  body,
  confirmLabel,
  danger = false,
  children,
}: {
  formAction: (formData: FormData) => void;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  children: ReactNode;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [asking, setAsking] = useState(false);
  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={(event) => {
        if (confirmed.current) {
          confirmed.current = false;
          return;
        }
        event.preventDefault();
        setAsking(true);
      }}
    >
      {children}
      {asking ? (
        <Dialog title={title} onClose={() => setAsking(false)}>
          <p>{body}</p>
          <div className="modal-actions">
            <button type="button" className="btn ghost" onClick={() => setAsking(false)}>
              Cancel
            </button>
            <button
              type="button"
              className={danger ? 'btn danger' : 'btn'}
              onClick={() => {
                confirmed.current = true;
                setAsking(false);
                formRef.current?.requestSubmit();
              }}
            >
              {confirmLabel}
            </button>
          </div>
        </Dialog>
      ) : null}
    </form>
  );
}

export function ActiveToggleForm({ username, active, isSelf }: { username: string; active: boolean; isSelf: boolean }) {
  const [state, formAction, pending] = useForm(setActiveAction);
  if (isSelf && active) {
    return <p className="hint">You cannot disable your own account.</p>;
  }
  const fields = (
    <>
      <Result state={state} />
      <input type="hidden" name="username" value={username} />
      <input type="hidden" name="active" value={active ? 'false' : 'true'} />
    </>
  );
  if (!active) {
    return (
      <form action={formAction}>
        {fields}
        <button className="btn success" type="submit" disabled={pending} aria-busy={pending || undefined}>
          Enable user
        </button>
      </form>
    );
  }
  return (
    <ConfirmingForm
      formAction={formAction}
      title={`Disable ${username}?`}
      body="They are signed out within 30 seconds and cannot sign in until you enable them again. Nothing they did is deleted."
      confirmLabel="Disable user"
      danger
    >
      {fields}
      <button className="btn danger" type="submit" disabled={pending} aria-busy={pending || undefined}>
        Disable user
      </button>
    </ConfirmingForm>
  );
}

export function SignOutEverywhereForm({ username, isSelf }: { username: string; isSelf: boolean }) {
  const [state, formAction, pending] = useForm(signOutEverywhereAction);
  return (
    <ConfirmingForm
      formAction={formAction}
      title="Sign out everywhere?"
      body={
        isSelf
          ? 'This ends all your sessions, including this one. You will need to sign in again.'
          : `Every open session of ${username} ends within 30 seconds. They can sign in again straight away.`
      }
      confirmLabel="Sign out everywhere"
    >
      <Result state={state} />
      <input type="hidden" name="username" value={username} />
      <button className="btn ghost" type="submit" disabled={pending} aria-busy={pending || undefined}>
        {UI.out}
        Sign out everywhere
      </button>
    </ConfirmingForm>
  );
}
