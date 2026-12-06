import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Shell } from '../components/Shell';
import { NavIcon, UI } from '../components/NavIcon';
import { UserRowMenu } from '../components/admin/UserRowMenu';
import { dateTime, shortDate, shortDateTime } from '@/lib/format';
import { can, ROLE_LABELS } from '@/lib/permissions';
import { getCurrentUser } from '@/lib/session-server';
import { envAdminUsername, listUsers, USERS_MIGRATION_MESSAGE, usersTableAvailable, type CrmUser } from '@/lib/users';
import { AddUserButton, CreateUserPanel } from './user-forms';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Manage users' };

function countLine(users: CrmUser[]) {
  const disabled = users.filter((row) => !row.active).length;
  const total = `${users.length} ${users.length === 1 ? 'user' : 'users'}`;
  return disabled ? `${total}, ${disabled} disabled` : total;
}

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
  const ready = !loadError && available;

  return (
    <Shell
      title="Manage users"
      subtitle="Who can sign in, and what each person may do. Every change is written to the audit log."
      actions={ready ? <AddUserButton /> : undefined}
    >
      <div className="pt-admin">
        {loadError ? (
          <div className="alert danger" role="alert">
            {UI.alert}
            <div>
              <strong>Users could not be loaded</strong>
              <p>{loadError}</p>
              <div className="btn-row pt-admin-alert-actions">
                <Link className="btn small ghost" href="/users">
                  Try again
                </Link>
              </div>
            </div>
          </div>
        ) : !available ? (
          <div className="alert warn" role="alert">
            {UI.alert}
            <div>
              <strong>Named users need a database update</strong>
              <p>{USERS_MIGRATION_MESSAGE}</p>
            </div>
          </div>
        ) : (
          <>
            <section className="panel flush" aria-labelledby="users-list-title">
              <div className="panel-head">
                <div>
                  <h2 id="users-list-title">All users</h2>
                  <p>{users.length ? countLine(users) : 'Nobody added yet'}</p>
                </div>
              </div>
              {users.length === 0 ? (
                <div className="pt-admin-pad">
                  <div className="empty">
                    <strong>No named users yet</strong>
                    Add one for each person who works in the CRM with the form below. Until then only the built-in
                    admin can sign in.
                  </div>
                </div>
              ) : (
                <div className="table-wrap cards pt-admin-table">
                  <table>
                    <caption className="visually-hidden">CRM users</caption>
                    <thead>
                      <tr>
                        <th scope="col">User</th>
                        <th scope="col">Role</th>
                        <th scope="col">Status</th>
                        <th scope="col">Last sign-in</th>
                        <th scope="col" className="pt-admin-hide-phone">Added</th>
                        <th scope="col"><span className="visually-hidden">Actions</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.map((row) => {
                        const href = `/users/${encodeURIComponent(row.username)}`;
                        const isSelf = row.username === user.username && user.source === 'db';
                        return (
                          <tr key={row.username}>
                            <th scope="row" data-label="User">
                              <Link className="main-cell" href={href}>
                                {row.displayName || row.username}
                                {isSelf ? <span className="badge plain pt-admin-you">You</span> : null}
                              </Link>
                              {row.displayName ? <span className="sub mono">{row.username}</span> : null}
                            </th>
                            <td data-label="Role">
                              <span className="badge plain">{ROLE_LABELS[row.role]}</span>
                            </td>
                            <td data-label="Status">
                              {row.active ? <span className="badge success">Active</span> : <span className="badge disabled">Disabled</span>}
                            </td>
                            <td data-label="Last sign-in" className="nowrap">
                              {row.lastLoginAt ? (
                                <span title={dateTime(row.lastLoginAt)}>{shortDateTime(row.lastLoginAt)}</span>
                              ) : (
                                <span className="muted">Never</span>
                              )}
                            </td>
                            <td data-label="Added" className="nowrap pt-admin-hide-phone">
                              {row.createdAt ? shortDate(row.createdAt, 'time') : <span className="muted">Unknown</span>}
                            </td>
                            <td data-label="">
                              <div className="actions invoice-actions">
                                <Link className="btn small ghost" href={href} aria-label={`Edit user ${row.username}`}>
                                  Edit
                                </Link>
                                <UserRowMenu username={row.username} active={row.active} isSelf={isSelf} />
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <CreateUserPanel startOpen={users.length === 0} />
          </>
        )}

        <div className="alert info pt-admin-note">
          <NavIcon name="shield" />
          <p>
            Built-in admin <b className="mono">{envAdmin}</b> (set with CRM_USERNAME and CRM_PASSWORD) can always sign in,
            also when the database or this list is unavailable. It is not listed here and cannot be disabled from the CRM.
          </p>
        </div>
      </div>
    </Shell>
  );
}
