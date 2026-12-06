'use client';

import { RowMenu, type RowMenuItem } from '../RowMenu';

/**
 * "More" menu of a row on /users. The items are links to the matching section of the user's page, where the
 * action itself (with its confirm step) lives, so they are labelled as places, not as actions.
 */
export function UserRowMenu({ username, active, isSelf }: { username: string; active: boolean; isSelf: boolean }) {
  const href = `/users/${encodeURIComponent(username)}`;
  const items: RowMenuItem[] = [
    { key: 'password', label: 'Go to reset password', href: `${href}#password` },
    { key: 'sessions', label: 'Go to sessions', href: `${href}#sessions` },
    active
      ? {
          key: 'disable',
          label: 'Go to disable user',
          href: `${href}#access`,
          disabled: isSelf,
          note: isSelf ? 'You cannot disable your own account' : undefined,
        }
      : { key: 'enable', label: 'Go to enable user', href: `${href}#access` },
  ];
  return <RowMenu label={`More actions for ${username}`} items={items} />;
}
