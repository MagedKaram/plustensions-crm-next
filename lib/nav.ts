// The CRM navigation in one place: sidebar groups, the phone bottom bar, and the tabs that link pages
// belonging to one area (for example goods invoices, the goods overview, upload and the goods report).
// URLs never change here; only labels and grouping. Pure module (server and client).

import { can, pagePermission, type Role } from './permissions';

export type NavIcon = 'today' | 'invoice' | 'users' | 'phone' | 'trend' | 'box' | 'receipt' | 'chart' | 'lock' | 'shield' | 'upload' | 'home';
export type NavCountKey = 'overdue' | 'needsCall' | 'today';

export type NavTab = { href: string; label: string; match: (path: string) => boolean };

export type NavItem = {
  href: string;
  label: string;
  /** Short label for the phone bottom bar. */
  short?: string;
  icon: NavIcon;
  match: (path: string) => boolean;
  count?: NavCountKey;
  /** 'neutral': a grey badge (a to-do count, not something wrong). Default: the red badge. */
  countTone?: 'neutral';
  /** Pages shown as tabs under the title while you are in this area. */
  tabs?: NavTab[];
  /** Place in the phone bottom bar (lower first; the bar has at most 4 items). Absent: not in the bar. */
  bottom?: number;
  /** Only these roles get the item in the bottom bar (absent: every role that may open it). */
  bottomRoles?: readonly Role[];
};

export type NavSection = { title: string; items: NavItem[] };

const at = (prefix: string) => (p: string) => p === prefix || p.startsWith(prefix + '/');
const exactly = (path: string) => (p: string) => p === path;

const GOODS_TABS: NavTab[] = [
  { href: '/tax/invoices', label: 'Invoices', match: at('/tax/invoices') },
  { href: '/tax', label: 'Overview', match: exactly('/tax') },
  { href: '/tax/upload', label: 'Upload', match: at('/tax/upload') },
  { href: '/reports/goods', label: 'Report', match: at('/reports/goods') },
];

const SALES_TABS: NavTab[] = [
  { href: '/sales', label: 'Overview', match: exactly('/sales') },
  { href: '/sales/customers', label: 'Customers', match: at('/sales/customers') },
  { href: '/sales/products', label: 'Products', match: at('/sales/products') },
];

const EXPENSE_TABS: NavTab[] = [
  { href: '/bank', label: 'Expenses', match: at('/bank') },
  { href: '/tax/upload', label: 'Upload', match: at('/tax/upload') },
  { href: '/reports/expenses', label: 'Report', match: at('/reports/expenses') },
];

export const NAV: NavSection[] = [
  {
    title: 'Money in',
    items: [
      // The daily call list (salons to call and why). In the phone bottom bar it takes the place of "Needs a
      // call" for admin and operator (Today already lists those salons, as unpaid reasons); the accountant
      // keeps "Needs a call", where invoices are handed to the accountant.
      {
        href: '/today', label: 'Today', icon: 'today', match: at('/today'), count: 'today', countTone: 'neutral',
        bottom: 3, bottomRoles: ['admin', 'operator'],
      },
      { href: '/', label: 'Invoices', icon: 'invoice', match: (p) => p === '/' || at('/invoices')(p), count: 'overdue', bottom: 1 },
      { href: '/customers', label: 'Customers', icon: 'users', match: at('/customers'), bottom: 2 },
      {
        href: '/accountant', label: 'Needs a call', short: 'Calls', icon: 'phone', match: at('/accountant'), count: 'needsCall',
        bottom: 3, bottomRoles: ['accountant'],
      },
    ],
  },
  {
    title: 'Sales',
    items: [
      { href: '/sales', label: 'Sales', icon: 'trend', match: at('/sales'), tabs: SALES_TABS },
    ],
  },
  {
    title: 'Purchases',
    items: [
      {
        href: '/tax/invoices', label: 'Goods invoices', short: 'Goods', icon: 'box',
        match: (p) => at('/tax')(p) || at('/reports/goods')(p), tabs: GOODS_TABS,
      },
      {
        href: '/bank', label: 'Expenses', icon: 'receipt',
        match: (p) => at('/bank')(p) || at('/reports/expenses')(p), tabs: EXPENSE_TABS,
      },
    ],
  },
  {
    title: 'Reports',
    items: [
      { href: '/reports/pnl', label: 'Profit & loss', short: 'P&L', icon: 'chart', match: at('/reports/pnl'), bottom: 4 },
      { href: '/periods', label: 'Close a quarter', icon: 'lock', match: at('/periods') },
    ],
  },
];

/** The user-menu link (kept out of the main groups). */
export const USERS_ITEM: NavItem = { href: '/users', label: 'Manage users', icon: 'shield', match: at('/users') };

export function canOpen(role: Role, href: string): boolean {
  const permission = pagePermission(href.split('?')[0]);
  return !permission || can(role, permission);
}

/** The item as the role sees it: no bottom-bar place when the bar is not meant for this role (bottomRoles). */
function forRole(item: NavItem, role: Role): NavItem {
  return !item.bottomRoles || item.bottomRoles.includes(role) ? item : { ...item, bottom: undefined };
}

/**
 * Sections and items the role may open; a tab list keeps only the tabs the role may open. An item keeps its
 * bottom-bar place only for its bottomRoles.
 */
export function navFor(role: Role): NavSection[] {
  return NAV.map((section) => ({
    ...section,
    items: section.items
      .map((item): NavItem | null => {
        // An area whose main page is closed to the role still shows when one of its tabs is open to it.
        const tabs = item.tabs?.filter((tab) => canOpen(role, tab.href));
        if (!canOpen(role, item.href)) {
          if (!tabs?.length) return null;
          return { ...forRole(item, role), href: tabs[0].href, tabs };
        }
        return { ...forRole(item, role), tabs };
      })
      .filter((item): item is NavItem => Boolean(item)),
  })).filter((section) => section.items.length > 0);
}

/** The active item for a path (the first match wins). */
export function activeItem(sections: NavSection[], path: string): NavItem | null {
  for (const section of sections) for (const item of section.items) if (item.match(path)) return item;
  return null;
}

/**
 * Up to four items for the phone bottom bar: the items with a place, in that order (ties in menu order), then
 * the other items in menu order for a role that cannot open one of them (an operator has no P&L).
 * admin: Invoices, Customers, Today, P&L. operator: Invoices, Customers, Today, Needs a call.
 * accountant: Invoices, Customers, Needs a call, P&L.
 */
export function bottomItems(sections: NavSection[]): NavItem[] {
  const all = sections.flatMap((s) => s.items);
  const placed = (item: NavItem) => typeof item.bottom === 'number';
  const marked = all
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => placed(item))
    .sort((a, b) => (a.item.bottom ?? 0) - (b.item.bottom ?? 0) || a.index - b.index)
    .map(({ item }) => item);
  const rest = all.filter((item) => !placed(item));
  return [...marked, ...rest].slice(0, 4);
}
