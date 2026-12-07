'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { USERS_ITEM, canOpen, navFor, type NavCountKey } from '@/lib/nav';
import type { NavCounts } from '@/lib/nav-counts';
import type { Role } from '@/lib/permissions';
import { NavIcon, UI } from './NavIcon';

export type SidebarUser = {
  username: string;
  displayName: string;
  role: Role;
  roleLabel: string;
  /** The env (CRM_USERNAME) admin login. */
  builtIn: boolean;
};

function Count({ value, label, tone }: { value?: number; label: string; tone?: 'neutral' }) {
  if (!value) return null;
  return (
    <span className={tone ? `nav-count ${tone}` : 'nav-count'}>
      <span aria-hidden="true">{value > 99 ? '99+' : value}</span>
      <span className="visually-hidden">, {value} {label}</span>
    </span>
  );
}

const COUNT_LABELS: Record<NavCountKey, string> = { overdue: 'overdue', needsCall: 'need a call', today: 'to call today' };

export function Sidebar({ user, counts = {} }: { user: SidebarUser; counts?: NavCounts }) {
  const pathname = usePathname() || '/';
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  // Mirrors `open` for the pathname effect below, which must not re-run when only `open` changes.
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  // A nav link was clicked. The pathname effect below misses links to the current pathname with other
  // search params (for example "Invoices" from /?status=paid), so close the drawer here too.
  const followNavLink = useCallback(() => {
    if (!openRef.current) return;
    openRef.current = false;
    setOpen(false);
    const main = document.getElementById('main');
    if (main) main.focus({ preventScroll: true });
  }, []);

  // A link was followed: close the drawer. The focused link is inside the now hidden panel, so focus would
  // fall back to <body>; move it to the page content instead (like a full page load with the skip link).
  useEffect(() => {
    if (!openRef.current) return;
    openRef.current = false;
    setOpen(false);
    const main = document.getElementById('main');
    if (main) main.focus({ preventScroll: true });
    else buttonRef.current?.focus();
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    // Move focus into the drawer.
    panelRef.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    };
    // Closing when focus leaves both the drawer and its button (e.g. Tab past the last item).
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (target && !panelRef.current?.contains(target) && !buttonRef.current?.contains(target)) close(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [open, close]);

  const sections = navFor(user.role);
  const initial = (user.displayName[0] || user.username[0] || 'U').toUpperCase();
  const canManageUsers = canOpen(user.role, USERS_ITEM.href);
  const usersActive = USERS_ITEM.match(pathname);

  return (
    <aside className={`sidebar no-print${open ? ' is-open' : ''}`}>
      <div className="sidebar-top">
        <Link className="brand" href="/" aria-label="Plus Tensions CRM, home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="brand-logo" src="/plustensions-logo.png" alt="" width={32} height={32} />
          <div>
            <div className="brand-name">Plus Tensions</div>
            <div className="brand-sub">CRM</div>
          </div>
        </Link>
        <button
          ref={buttonRef}
          type="button"
          className="menu-btn"
          aria-expanded={open}
          aria-controls="sidebar-panel"
          onClick={() => (open ? close(true) : setOpen(true))}
        >
          {open ? UI.x : UI.menu}
          <span>{open ? 'Close menu' : 'Menu'}</span>
        </button>
      </div>

      <div className="sidebar-panel" id="sidebar-panel" ref={panelRef}>
        <nav className="nav" aria-label="Main">
          {sections.map((section) => (
            <div className="nav-group" key={section.title}>
              <div className="nav-section" aria-hidden="true">{section.title}</div>
              <ul role="list" aria-label={section.title}>
                {section.items.map((item) => {
                  const active = item.match(pathname);
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        className={`nav-item${active ? ' active' : ''}`}
                        aria-current={active ? 'page' : undefined}
                        onClick={followNavLink}
                      >
                        <NavIcon name={item.icon} />
                        <span className="nav-label">{item.label}</span>
                        {item.count ? <Count value={counts[item.count]} label={COUNT_LABELS[item.count]} tone={item.countTone} /> : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          {canManageUsers ? (
            <Link
              href={USERS_ITEM.href}
              className={`nav-item${usersActive ? ' active' : ''}`}
              aria-current={usersActive ? 'page' : undefined}
              onClick={followNavLink}
            >
              <NavIcon name={USERS_ITEM.icon} />
              <span className="nav-label">{USERS_ITEM.label}</span>
            </Link>
          ) : null}
          <div className="side-user">
            <div className="side-avatar" aria-hidden="true">{initial}</div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="side-user-name">{user.displayName}</div>
              <small>
                {user.roleLabel}
                {user.displayName !== user.username ? `, ${user.username}` : ''}
                {user.builtIn ? ' (built-in)' : ''}
              </small>
            </div>
          </div>
          <form action="/api/logout" method="post">
            <button className="logout-btn" type="submit">
              {UI.out}
              Sign out
            </button>
          </form>
        </div>
      </div>
    </aside>
  );
}
