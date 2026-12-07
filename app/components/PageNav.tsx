'use client';

// Tabs between the pages of one area (goods, expenses) and the phone bottom bar. Both follow the
// current path, so pages do not have to pass anything.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { activeItem, bottomItems, navFor } from '@/lib/nav';
import type { NavCounts } from '@/lib/nav-counts';
import type { Role } from '@/lib/permissions';
import { NavIcon } from './NavIcon';

export function SectionTabs({ role }: { role: Role }) {
  const pathname = usePathname() || '/';
  const item = activeItem(navFor(role), pathname);
  if (!item?.tabs || item.tabs.length < 2) return null;
  return (
    <nav className="page-tabs no-print" aria-label={`${item.label} pages`}>
      <div className="section-tabs">
        {item.tabs.map((tab) => {
          const active = tab.match(pathname);
          return (
            <Link key={tab.href} href={tab.href} aria-current={active ? 'page' : undefined}>
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export function BottomBar({ role, counts = {} }: { role: Role; counts?: NavCounts }) {
  const pathname = usePathname() || '/';
  const items = bottomItems(navFor(role));
  if (items.length < 2) return null;
  return (
    <nav className="bottom-bar no-print" aria-label="Quick links" style={{ ['--bb-count' as string]: items.length }}>
      {items.map((item) => {
        const active = item.match(pathname);
        const count = item.count ? counts[item.count] : 0;
        return (
          <Link key={item.href} href={item.href} aria-current={active ? 'page' : undefined}>
            <NavIcon name={item.icon} />
            <span>{item.short || item.label}</span>
            {count ? <span className={item.countTone ? `nav-count ${item.countTone}` : 'nav-count'} aria-hidden="true">{count > 99 ? '99+' : count}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
