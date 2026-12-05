import { randomBytes } from 'crypto';

/**
 * An error whose message was written for the operator and is safe to show in the browser
 * (for example "Paid invoices cannot be deleted." or the result text the n8n flows send back).
 * Anything else (pg errors, fetch errors, stack traces) is logged on the server and replaced
 * with a short generic message plus a reference id.
 */
export class UserFacingError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'UserFacingError';
    this.status = status;
  }
}

export function isUserFacingError(error: unknown): error is UserFacingError {
  return error instanceof UserFacingError;
}

/**
 * Text that may be sent to the browser for `error`.
 * A UserFacingError keeps its message. Any other error is logged with `context` and a reference id,
 * and the browser gets `fallback (ref <id>)`, so the operator can quote the id and the log can be found.
 */
export function publicErrorMessage(error: unknown, fallback: string, context: string): string {
  if (isUserFacingError(error)) return error.message;
  const ref = randomBytes(4).toString('hex');
  const detail = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error);
  console.error(`[crm-error] ref=${ref} context=${context} ${detail}`);
  return `${fallback} (ref ${ref})`;
}

/** HTTP status to use for `error`: the UserFacingError status, otherwise 500. */
export function publicErrorStatus(error: unknown): number {
  return isUserFacingError(error) ? error.status : 500;
}
