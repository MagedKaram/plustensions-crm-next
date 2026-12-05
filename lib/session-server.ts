import { cookies } from 'next/headers';
import { SESSION_COOKIE, verifySessionToken } from './session';
import { UserFacingError } from './errors';

/**
 * Defence in depth for server actions and server components: the middleware already blocks
 * requests without a valid session, but a server action re-checks it here before it changes data.
 * Throws UserFacingError('Your session has expired. Sign in again.', 401) when the session is missing or invalid.
 */
export async function assertSession(): Promise<void> {
  const store = await cookies();
  const session = await verifySessionToken(store.get(SESSION_COOKIE)?.value);
  if (!session) throw new UserFacingError('Your session has expired. Sign in again.', 401);
}
