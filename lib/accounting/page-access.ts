// Session / permission checks for page renders of the accounting area and the reports.
//
// Page renders must not call requirePermission(): it throws 401/403, which lands in app/error.tsx
// for a signed-out, disabled or "signed out everywhere" user. Pages redirect instead (to /login
// with a return path, or /?denied=1 for a role without the permission). Server actions and route
// handlers keep requirePermission. redirect() throws, so call these outside any try/catch.

import { redirect } from 'next/navigation';

import { requirePagePermission, getCurrentUser, type CurrentUser } from '../session-server';

import type { IncludeMode } from './bookable';
import type { AccountingKindConfig } from './kinds';
import { listHref, type ListState } from './list-params';

/** /login with a return path (the login form only follows safe same-site paths). */
export function loginHref(nextPath: string): string {
  return `/login?next=${encodeURIComponent(nextPath)}`;
}

/** The list page with its current filters, to come back to after signing in. */
export function recordListReturnPath(cfg: Pick<AccountingKindConfig, 'listPath'>, state: Partial<ListState>): string {
  return listHref(cfg.listPath, state);
}

/** The record detail page (the raw route segment is encoded). */
export function recordDetailReturnPath(cfg: Pick<AccountingKindConfig, 'detailPath'>, id: string): string {
  return cfg.detailPath(encodeURIComponent(id));
}

/** The goods overview (/tax), keeping include=all. */
export function taxOverviewReturnPath(include: IncludeMode): string {
  return include === 'all' ? '/tax?include=all' : '/tax';
}

/** accounting.view for a page render: redirects to /login (back to `nextPath`) or /?denied=1. */
export function requireAccountingPage(nextPath: string): Promise<CurrentUser> {
  return requirePagePermission('accounting.view', nextPath);
}

/**
 * The signed-in user of a report page; without a session (signed out, disabled, signed out
 * everywhere) a redirect to /login that comes back to `nextPath`. The page itself still shows its
 * "no permission" panel for a role that lacks the report permission.
 */
export async function reportPageUser(nextPath: string): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect(loginHref(nextPath));
  return user;
}
