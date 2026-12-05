// Result type for server actions: never throw to the client (Next.js hides thrown messages in
// production), return { ok: false, error } with a safe message instead.

import { publicErrorMessage } from './errors';

export type ActionResult = { ok: true; message?: string } | { ok: false; error: string };

export const actionOk = (message?: string): ActionResult => (message ? { ok: true, message } : { ok: true });

export const actionError = (error: string): ActionResult => ({ ok: false, error });

/**
 * Runs fn and maps any thrown error to { ok: false, error } through publicErrorMessage
 * (UserFacingError text is shown as is; anything else becomes `${fallback} (ref …)` and is logged).
 * Do not call redirect() inside fn: it throws NEXT_REDIRECT, which this would swallow.
 */
export async function runAction(
  fn: () => Promise<ActionResult | void>,
  fallback: string,
  context: string,
): Promise<ActionResult> {
  try {
    const result = await fn();
    return result ?? { ok: true };
  } catch (error) {
    return { ok: false, error: publicErrorMessage(error, fallback, context) };
  }
}
