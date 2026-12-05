import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Shell } from '../components/Shell';
import { dateTime } from '@/lib/format';
import { can, ROLE_LABELS } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { envAdminUsername, listUsers, USERS_MIGRATION_MESSAGE, usersTableAvailable, type CrmUser } from '@/lib/users';
import { CreateUserForm } from './user-forms';

export const dynamic = 'force-dynamic';

export default async function UsersPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login?next=%2Fusers');
  if (!can(user.role, 'users.manage')) redirect('/?denied=1');

  let available = false;
  let users: CrmUser[] = [];
  let loadError = '';
  try {
    available = await usersTableAvailable();
    if (available) users = await listUsers();
  } catch (error) {
    console.error(`[users-page] ${error instanceof Error ? error.message : String(error)}`);
    loadError = 'The user list could not be loaded. Check the database connection and try again.';
  }

  const envAdmin = envAdminUsername();

  return (
    <Shell title="Users" subtitle="Named sign-ins with a role each. Every change is written to the audit log." crumb="Users">
      <p className="notice">
        Break-glass login: the env admin <b>{envAdmin}</b> (CRM_USERNAME / CRM_PASSWORD) always works as an admin, also
        when the database or this list is unavailable. It is not listed here and cannot be disabled from the CRM.
      </p>

      {loadError ? (
        <div className="panel error-panel" role="alert">
          <h2>Users unavailable</h2>
          <p className="msg">{loadError}</p>
        </div>
      ) : !available ? (
        <div className="panel error-panel" role="alert">
          <div className="panel-head">
            <h2>Run DB Migrations v2</h2>
            <span className="pill">Setup</span>
          </div>
          <p className="muted">{USERS_MIGRATION_MESSAGE}</p>
        </div>
      ) : (
        <>
          <section className="panel" aria-labelledby="users-list-title">
            <div className="panel-head">
              <h2 id="users-list-title">All users</h2>
              <span className="pill">{users.length} {users.length === 1 ? 'user' : 'users'}</span>
            </div>
            {users.length === 0 ? (
              <div className="empty">
                <strong>No named users yet</strong>
                Create the first one below. Until then only the env admin can sign in.
              </div>
            ) : (
              <div className="table-wrap cards">
                <table>
                  <caption className="visually-hidden">CRM users</caption>
                  <thead>
                    <tr>
                      <th scope="col">Username</th>
                      <th scope="col">Display name</th>
                      <th scope="col">Role</th>
                      <th scope="col">Status</th>
                      <th scope="col">Last sign-in</th>
                      <th scope="col"><span className="visually-hidden">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((row) => (
                      <tr key={row.username}>
                        <th scope="row" data-label="Username">
                          <span className="mono">{row.username}</span>
                          {row.username === user.username && user.source === 'db' ? <span className="sub">You</span> : null}
                        </th>
                        <td data-label="Display name">{row.displayName || <span className="muted">-</span>}</td>
                        <td data-label="Role">{ROLE_LABELS[row.role]}</td>
                        <td data-label="Status">
                          {row.active ? <span className="badge success">Active</span> : <span className="badge disabled">Disabled</span>}
                        </td>
                        <td data-label="Last sign-in">{row.lastLoginAt ? dateTime(row.lastLoginAt) : <span className="muted">Never</span>}</td>
                        <td data-label="">
                          <Link className="btn ghost small" href={`/users/${encodeURIComponent(row.username)}`} aria-label={`Edit user ${row.username}`}>
                            Edit
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel" aria-labelledby="users-create-title">
            <div className="panel-head">
              <h2 id="users-create-title">Create a user</h2>
            </div>
            <CreateUserForm />
          </section>
        </>
      )}
    </Shell>
  );
}
