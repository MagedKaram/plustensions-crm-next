'use client';

// A form that runs a server action returning ActionResult (lib/action-result.ts) through
// useActionState: errors are shown inline (role=alert), success messages in a polite live region,
// and the submit button is disabled while the action runs (no double submit).
//
// The form is submitted from onSubmit (not the `action` prop) so React does not reset the fields
// afterwards: on a validation error the user keeps what they typed.
//
// Success messages survive the server re-render that follows a successful action
// (revalidatePath), as long as the ActionForm stays mounted at the same place: swap label /
// action / children of ONE ActionForm (same key) instead of rendering a different one (void <->
// restore, lock <-> unlock), and use `hidden` instead of unmounting a form whose action made it
// irrelevant (clear duplicate): it then renders only the outcome message.

import { startTransition, useActionState, useId, type FormEvent, type ReactNode } from 'react';

import type { ActionResult } from '@/lib/action-result';

export type FormAction = (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;

type Props = {
  action: FormAction;
  children?: ReactNode;
  submitLabel: string;
  pendingLabel?: string;
  /** Extra class for the submit button (default 'btn'). */
  submitClassName?: string;
  /** aria-label of the submit button (when the visible label lacks context). */
  submitAriaLabel?: string;
  /** window.confirm text asked before submitting. */
  confirmMessage?: string;
  /** Disable the form (the reason is shown next to the button). */
  disabledReason?: string;
  className?: string;
  /** Lay the button out next to the fields instead of below them. */
  inline?: boolean;
  /** Render only the last outcome message (no form), keeping the state mounted. */
  hidden?: boolean;
};

function Outcome({ state }: { state: ActionResult | null }) {
  return (
    <div aria-live="polite" style={{ marginTop: state ? 12 : 0 }}>
      {state && !state.ok ? (
        <div className="login-error" role="alert" style={{ marginBottom: 0 }}>
          {state.error}
        </div>
      ) : null}

      {state && state.ok && state.message ? (
        <div className="flash" role="status" style={{ marginBottom: 0 }}>
          {state.message}
        </div>
      ) : null}
    </div>
  );
}

export function ActionForm({
  action,
  children,
  submitLabel,
  pendingLabel = 'Working…',
  submitClassName = 'btn',
  submitAriaLabel,
  confirmMessage,
  disabledReason,
  className,
  inline = false,
  hidden = false,
}: Props) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action, null);
  const reasonId = useId();
  const disabled = Boolean(disabledReason);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || disabled) return;
    if (confirmMessage && !window.confirm(confirmMessage)) return;
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  }

  if (hidden) return <Outcome state={state} />;

  return (
    <form
      className={className}
      onSubmit={onSubmit}
      aria-busy={pending}
      style={inline ? { display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' } : undefined}
    >
      {children}

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          className={submitClassName}
          type="submit"
          disabled={pending || disabled}
          aria-label={submitAriaLabel}
          aria-describedby={disabledReason ? reasonId : undefined}
          title={disabledReason}
        >
          {pending ? pendingLabel : submitLabel}
        </button>

        {disabledReason ? (
          <span id={reasonId} className="muted" style={{ fontSize: 12.5 }}>
            {disabledReason}
          </span>
        ) : null}
      </div>

      <Outcome state={state} />
    </form>
  );
}
