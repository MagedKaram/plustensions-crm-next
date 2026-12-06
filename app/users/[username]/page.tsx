import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { Shell } from '../../components/Shell';
import { UI } from '../../components/NavIcon';
import { dateTime } from '@/lib/format';
import { can, ROLE_LABELS } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { getUser, normalizeUsername, USERS_MIGRATION_MESSAGE, usersTableAvailable, type CrmUser } from '@/lib/users';
import { ActiveToggleForm, EditUserForm, ResetPasswordForm, SignOutEverywhereForm } from '../user-forms';

export const dynamic = 'force-dynamic';

type Params = Promise<{ username: string }>;

const TRAIL = [{ href: '/users', label: 'Manage users' }];

/**
 * Title from the user row (one single-row query), so a username that does not exist gets "Page not found"
 * instead of whatever was typed in the URL. Only looked up for people who may manage users.
 */
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { username: raw } = await params;
  try {
    const current = await getCurrentUser();
    if (!current || !can(current.role, 'users.manage')) return { title: 'User' };
    const user = await getUser(normalizeUsername(decodeURIComponent(raw)));
    return { title: user ? user.displayName || user.username : 'Page not found' };
  } catch {
    return { title: 'User' };
  }
}

export default async function UserDetailPage({ params }: { params: Params }) {
  const { username: raw } = await params;
  let username = '';
  try {
    username = normalizeUsername(decodeURIComponent(raw));
  } catch {
    notFound();
  }

  const current = await getCurrentUser();
  if (!current) redirect(`/login?next=${encodeURIComponent(`/users/${encodeURIComponent(username)}`)}`);
  if (!can(current.role, 'users.manage')) redirect('/?denied=1');

  if (!(await usersTableAvailable().catch(() => false))) {
    return (
      <Shell title="User" trail={TRAIL}>
        <div className="pt-admin">
          <div className="alert warn" role="alert">
            {UI.alert}
            <div>
              <strong>Named users need a database update</strong>
              <p>{USERS_MIGRATION_MESSAGE}</p>
            </div>
          </div>
        </div>
      </Shell>
    );
  }

  const user: CrmUser | null = await getUser(username);
  if (!user) notFound();
  const isSelf = current.source === 'db' && current.username === user.username;
  const title = user.displayName || user.username;

  return (
    <Shell
      title={title}
      trail={TRAIL}
      subtitle={
        <span className="pt-admin-head">
          <span className="badge plain">{ROLE_LABELS[user.role]}</span>
          {user.active ? <span className="badge success">Active</span> : <span className="badge disabled">Disabled</span>}
          {isSelf ? <span className="badge plain">You</span> : null}
          {user.displayName ? <span className="mono">{user.username}</span> : null}
        </span>
      }
    >
      <div className="pt-admin">
        {!user.active ? (
          <div className="alert warn" role="status">
            {UI.alert}
            <p>
              This user is disabled and cannot sign in. <a href="#access">Enable this user</a> to let them sign in again.
            </p>
          </div>
        ) : null}

        <div className="grid-2">
          <section className="panel" aria-labelledby="user-edit-title" id="profile">
            <div className="panel-head">
              <div>
                <h2 id="user-edit-title">Profile and role</h2>
                <p>A role change ends the user&apos;s open sessions.</p>
              </div>
            </div>
            <EditUserForm username={user.username} displayName={user.displayName} role={user.role} isSelf={isSelf} />
          </section>

          <section className="panel pt-admin-facts" aria-labelledby="user-facts-title">
            <div className="panel-head">
              <h2 id="user-facts-title">Details</h2>
            </div>
            <dl className="dl">
              <dt>Username</dt>
              <dd className="mono">{user.username}</dd>
              <dt>Role</dt>
              <dd>{ROLE_LABELS[user.role]}</dd>
              <dt>Status</dt>
              <dd>{user.active ? 'Active, can sign in' : 'Disabled, cannot sign in'}</dd>
              <dt>Last sign-in</dt>
              <dd>{user.lastLoginAt ? dateTime(user.lastLoginAt) : <span className="muted">Never</span>}</dd>
              <dt>Added</dt>
              <dd>{user.createdAt ? dateTime(user.createdAt) : <span className="muted">Unknown</span>}</dd>
              <dt>Last changed</dt>
              <dd>{user.updatedAt ? dateTime(user.updatedAt) : <span className="muted">Unknown</span>}</dd>
            </dl>
          </section>
        </div>

        <div className="grid-2">
          <section className="panel" aria-labelledby="user-password-title" id="password">
            <div className="panel-head">
              <div>
                <h2 id="user-password-title">Reset password</h2>
                <p>{isSelf ? 'Choose a new password for your own account.' : 'Set a new password and tell the person in person or by phone.'}</p>
              </div>
            </div>
            <ResetPasswordForm username={user.username} isSelf={isSelf} />
          </section>

          <section className="panel" aria-labelledby="user-sessions-title" id="sessions">
            <div className="panel-head">
              <div>
                <h2 id="user-sessions-title">Sessions</h2>
              </div>
            </div>
            <p className="pt-admin-panel-text">
              {isSelf
                ? 'Signing out everywhere ends all your sessions, including this one. Use it after signing in on a shared or lost device.'
                : 'Signing out everywhere ends every open session of this user within 30 seconds. They can sign in again straight away. Use it after a lost phone or a shared computer.'}
            </p>
            <SignOutEverywhereForm username={user.username} isSelf={isSelf} />
          </section>
        </div>

        {/* Your own account cannot be disabled, so there is no access panel for it. */}
        {isSelf && user.active ? null : (
          <section className={user.active ? 'panel danger-zone' : 'panel'} aria-labelledby="user-access-title" id="access">
            <div className="pt-admin-split">
              <div>
                <div className="panel-head">
                  <h2 id="user-access-title">{user.active ? 'Disable this user' : 'Enable this user'}</h2>
                </div>
                <p className="pt-admin-panel-text">
                  {user.active
                    ? 'A disabled user is signed out within 30 seconds and cannot sign in until enabled again. Nothing they did in the CRM is deleted.'
                    : 'Enabling lets this user sign in again with their current password.'}
                </p>
              </div>
              <ActiveToggleForm username={user.username} active={user.active} isSelf={isSelf} />
            </div>
          </section>
        )}

      </div>
    </Shell>
  );
}
