import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Shell } from '../../components/Shell';
import { dateTime } from '@/lib/format';
import { can, ROLE_LABELS } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { getUser, normalizeUsername, USERS_MIGRATION_MESSAGE, usersTableAvailable, type CrmUser } from '@/lib/users';
import { ActiveToggleForm, EditUserForm, ResetPasswordForm, SignOutEverywhereForm } from '../user-forms';

export const dynamic = 'force-dynamic';

type Params = Promise<{ username: string }>;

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
      <Shell title="User" crumb="Users">
        <div className="panel error-panel" role="alert">
          <h2>Run DB Migrations v2</h2>
          <p className="muted">{USERS_MIGRATION_MESSAGE}</p>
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
      subtitle={`${ROLE_LABELS[user.role]} · ${user.active ? 'active' : 'disabled'} · last sign-in ${user.lastLoginAt ? dateTime(user.lastLoginAt) : 'never'}`}
      crumb="Users"
      actions={
        <Link className="btn ghost" href="/users">
          Back to users
        </Link>
      }
    >
      {!user.active ? (
        <p className="notice" role="status">
          This user is disabled and cannot sign in.
        </p>
      ) : null}

      <div className="grid-2">
        <section className="panel" aria-labelledby="user-edit-title">
          <div className="panel-head">
            <h2 id="user-edit-title">Profile and role</h2>
            <span className="pill mono">{user.username}</span>
          </div>
          <EditUserForm username={user.username} displayName={user.displayName} role={user.role} isSelf={isSelf} />
        </section>

        <section className="panel" aria-labelledby="user-password-title">
          <div className="panel-head">
            <h2 id="user-password-title">Reset password</h2>
          </div>
          <ResetPasswordForm username={user.username} isSelf={isSelf} />
        </section>
      </div>

      <section className="panel danger-zone" aria-labelledby="user-access-title">
        <div className="panel-head">
          <h2 id="user-access-title">Access</h2>
        </div>
        <p className="muted" style={{ marginBottom: 14 }}>
          Signing out everywhere ends every open session of this user within 30 seconds. Disabling also blocks new
          sign-ins. Created {user.createdAt ? dateTime(user.createdAt) : '-'}.
        </p>
        <div className="btn-row">
          <SignOutEverywhereForm username={user.username} isSelf={isSelf} />
          <ActiveToggleForm username={user.username} active={user.active} isSelf={isSelf} />
        </div>
      </section>
    </Shell>
  );
}
