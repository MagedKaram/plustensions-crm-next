// Form state for the /users forms. React 19 resets an uncontrolled <form action> once its action resolves,
// and these actions never throw (runAction turns errors into { ok: false }), so a validation error would
// also clear the form. On an error the action therefore sends back the non-secret values the admin typed,
// plus a fresh formKey: the client remounts the fields with those values as defaultValue. Passwords are
// never sent back.

import type { ActionResult } from '@/lib/action-result';

export type UserFormValues = { username?: string; display_name?: string; role?: string };

export type UserFormResult = ActionResult & { values?: UserFormValues; formKey?: string };

const MAX_LENGTH = 200;

/** Keeps the typed values on an error result (trimmed to a sane length); a success result is returned as is. */
export function keepValues(result: ActionResult, values: UserFormValues, formKey: string): UserFormResult {
  if (result.ok) return result;
  const kept: UserFormValues = {};
  for (const name of ['username', 'display_name', 'role'] as const) {
    const value = values[name];
    if (typeof value === 'string') kept[name] = value.slice(0, MAX_LENGTH);
  }
  return { ...result, values: kept, formKey };
}
