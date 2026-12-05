'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { can, pagePermission, type Role } from '@/lib/permissions';

type Item = {
  href: string;
  label: string;
  icon: React.ReactNode;
  match: (p: string) => boolean;
};

type Section = { title: string; items: Item[] };

export type SidebarUser = {
  username: string;
  displayName: string;
  role: Role;
  roleLabel: string;
  /** The env (CRM_USERNAME) admin login. */
  builtIn: boolean;
};

const svg = (children: React.ReactNode) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    {children}
  </svg>
);

const I = {
  grid: svg(
    <>
      <rect x="3" y="3" width="7" height="9" />
      <rect x="14" y="3" width="7" height="5" />
      <rect x="14" y="12" width="7" height="9" />
      <rect x="3" y="16" width="7" height="5" />
    </>,
  ),
  invoice: svg(
    <>
      <path d="M4 3h16v18l-3-2-3 2-3-2-3 2-1-1V3z" />
      <path d="M8 7h8M8 11h8M8 15h5" />
    </>,
  ),
  users: svg(
    <>
      <path d="M17 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9.5" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    </>,
  ),
  receipt: svg(
    <>
      <path d="M5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17l-3-2-2 2-2-2-2 2-2-2-3 2z" />
      <path d="M9 8h6M9 12h6" />
    </>,
  ),
  upload: svg(
    <>
      <path d="M12 16V4M7 9l5-5 5 5" />
      <path d="M5 20h14" />
    </>,
  ),
  report: svg(
    <>
      <path d="M4 19V9" />
      <path d="M10 19V5" />
      <path d="M16 19v-7" />
      <path d="M22 19V3" />
      <path d="M2 21h22" />
    </>,
  ),
  check: svg(
    <>
      <path d="M9 11l3 3 8-8" />
      <path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9" />
    </>,
  ),
  lock: svg(
    <>
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>,
  ),
  shield: svg(
    <>
      <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" />
    </>,
  ),
};

const startsWith = (prefix: string) => (p: string) => p === prefix || p.startsWith(prefix + '/');

const NAV: Section[] = [
  {
    title: 'Sales',
    items: [
      { href: '/', label: 'Invoices', icon: I.invoice, match: (p) => p === '/' || startsWith('/invoices')(p) },
      { href: '/customers', label: 'Customers', icon: I.users, match: startsWith('/customers') },
      { href: '/accountant', label: 'Accountant follow-up', icon: I.check, match: startsWith('/accountant') },
    ],
  },
  {
    title: 'Accounting',
    items: [
      { href: '/tax', label: 'Goods overview', icon: I.grid, match: (p) => p === '/tax' },
      { href: '/tax/invoices', label: 'Goods invoices', icon: I.receipt, match: startsWith('/tax/invoices') },
      { href: '/tax/upload', label: 'Upload invoice', icon: I.upload, match: startsWith('/tax/upload') },
      { href: '/bank', label: 'Expenses', icon: I.receipt, match: startsWith('/bank') },
    ],
  },
  {
    title: 'Reports',
    items: [
      { href: '/reports/goods', label: 'Goods', icon: I.report, match: startsWith('/reports/goods') },
      { href: '/reports/expenses', label: 'Expenses', icon: I.report, match: startsWith('/reports/expenses') },
      { href: '/reports/pnl', label: 'P&L', icon: I.report, match: startsWith('/reports/pnl') },
      { href: '/periods', label: 'Periods', icon: I.lock, match: startsWith('/periods') },
    ],
  },
  {
    title: 'Admin',
    items: [{ href: '/users', label: 'Users', icon: I.shield, match: startsWith('/users') }],
  },
];

/** The nav sections (and items) the role may open; empty sections are dropped. */
function navFor(role: Role): Section[] {
  return NAV.map((section) => ({
    ...section,
    items: section.items.filter((item) => {
      const permission = pagePermission(item.href);
      return !permission || can(role, permission);
    }),
  })).filter((section) => section.items.length > 0);
}

export function Sidebar({ user }: { user: SidebarUser }) {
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

  return (
    <aside className={`sidebar no-print${open ? ' is-open' : ''}`}>
      <div className="sidebar-top">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">+t</div>
          <div>
            <div className="brand-name">Plus Tensions</div>
            <div className="brand-sub">CRM</div>
          </div>
        </div>
        <button
          ref={buttonRef}
          type="button"
          className="menu-btn"
          aria-expanded={open}
          aria-controls="sidebar-panel"
          onClick={() => (open ? close(true) : setOpen(true))}
        >
          {svg(open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />)}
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
                        {item.icon}
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="side-user">
            <div className="side-avatar" aria-hidden="true">{initial}</div>
            <div>
              <div className="side-user-name">{user.displayName}</div>
              <small>
                {user.roleLabel}
                {user.displayName !== user.username ? ` · ${user.username}` : ''}
                {user.builtIn ? ' · built-in' : ''}
              </small>
            </div>
          </div>
          <form action="/api/logout" method="post">
            <button className="logout-btn" type="submit">
              {svg(
                <>
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <path d="M16 17l5-5-5-5M21 12H9" />
                </>,
              )}
              Sign out
            </button>
          </form>
        </div>
      </div>
    </aside>
  );
}
