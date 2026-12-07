// Roles and permissions for named CRM users. Pure module (no DB, no Next imports), so the Edge
// middleware, server components, server actions and route handlers can all use it.
//
// admin      everything, including deletes, stuck-outbox fixes and user management
// operator   customer invoices day to day: resend, snooze, mark paid, accountant hand-off, call log
// accountant goods/expenses, reports, P&L, exports, period locks; reads customer invoices

export const ROLES = ['admin', 'operator', 'accountant'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'invoices.view',
  'invoices.act', // resend / snooze / mark paid (customer-visible or money status)
  'invoices.delete',
  'invoices.resolve_sending', // fix a customer invoice stuck in the 'sending' outbox state
  'invoices.export',
  'customers.view',
  'sales.view', // sales analysis: what customers buy, who is due to reorder, products
  'sales.contact', // log / undo a call on the Today list (customer_contacts)
  'accountant.view',
  'accountant.handoff',
  'accounting.view',
  'accounting.edit',
  'accounting.upload',
  'accounting.void',
  'accounting.delete', // hard delete through n8n (also removes the record for good)
  'accounting.export',
  'accounting.export_full_iban',
  'accounting.lock',
  'reports.view',
  'pnl.view',
  'users.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const GRANTS: Record<Role, readonly Permission[]> = {
  admin: PERMISSIONS,
  operator: [
    'invoices.view',
    'invoices.act',
    'invoices.export',
    'customers.view',
    'sales.view',
    'sales.contact',
    'accountant.view',
    'accountant.handoff',
  ],
  accountant: [
    'invoices.view',
    'invoices.export',
    'customers.view',
    'sales.view',
    'sales.contact',
    'accountant.view',
    'accountant.handoff',
    'accounting.view',
    'accounting.edit',
    'accounting.upload',
    'accounting.void',
    'accounting.export',
    'accounting.export_full_iban',
    'accounting.lock',
    'reports.view',
    'pnl.view',
  ],
};

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function can(role: Role | null | undefined, permission: Permission): boolean {
  if (!role || !isRole(role)) return false;
  return GRANTS[role].includes(permission);
}

export function permissionsFor(role: Role): Permission[] {
  return [...GRANTS[role]];
}

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  operator: 'Operator',
  accountant: 'Accountant',
};

// Page access, longest prefix wins. A page that is not listed needs only a valid session.
const PAGE_RULES: Array<[prefix: string, permission: Permission]> = [
  ['/users', 'users.manage'],
  ['/reports/pnl', 'pnl.view'],
  ['/reports', 'reports.view'],
  ['/periods', 'accounting.view'],
  ['/tax/upload', 'accounting.upload'],
  ['/tax', 'accounting.view'],
  ['/bank', 'accounting.view'],
  ['/accountant', 'accountant.view'],
  ['/customers', 'customers.view'],
  ['/sales', 'sales.view'],
  ['/today', 'sales.view'],
  ['/invoices', 'invoices.view'],
];

function matchesPrefix(pathname: string, prefix: string) {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

export function pagePermission(pathname: string): Permission | null {
  if (pathname === '/') return 'invoices.view';
  let best: [string, Permission] | null = null;
  for (const rule of PAGE_RULES) {
    if (matchesPrefix(pathname, rule[0]) && (!best || rule[0].length > best[0].length)) best = rule;
  }
  return best ? best[1] : null;
}

// API access by method + path. Handlers still check finer rules themselves (for example the
// full-IBAN export). null = no extra permission beyond a valid session.
export function apiPermission(method: string, pathname: string): Permission | null {
  const m = method.toUpperCase();
  const read = m === 'GET' || m === 'HEAD';
  if (matchesPrefix(pathname, '/api/actions')) return read ? 'invoices.view' : 'invoices.act';
  if (pathname === '/api/invoices/export') return 'invoices.export';
  if (matchesPrefix(pathname, '/api/invoices')) {
    if (m === 'DELETE') return 'invoices.delete';
    return read ? 'invoices.view' : 'invoices.resolve_sending';
  }
  if (matchesPrefix(pathname, '/api/customers')) return 'customers.view';
  if (matchesPrefix(pathname, '/api/sales')) return 'sales.view';
  if (matchesPrefix(pathname, '/api/accountant')) return 'accountant.view';
  if (matchesPrefix(pathname, '/api/tax/upload')) return 'accounting.upload';
  if (matchesPrefix(pathname, '/api/tax') || matchesPrefix(pathname, '/api/bank')) return 'accounting.export';
  if (matchesPrefix(pathname, '/api/reports')) return 'reports.view';
  if (matchesPrefix(pathname, '/api/users')) return 'users.manage';
  return null;
}

export type AccessDecision =
  | { allow: true; permission: Permission | null }
  | { allow: false; permission: Permission; respond: 'json' | 'redirect' };

/**
 * What the middleware does with a request that already has a valid session.
 * - /api/*: the method-aware apiPermission rule; a refusal is a 403 JSON answer.
 * - pages: the page's view permission (pagePermission) for every method. A server action is a POST to
 *   the page URL with a Next-Action header: only the view permission applies here (the action itself
 *   calls requirePermission for the write), and a refusal is a 403 JSON answer, not a redirect.
 * - other page requests that are refused are redirected (to '/?denied=1' by the middleware).
 */
export function decideAccess(method: string, pathname: string, role: Role, isServerAction = false): AccessDecision {
  // Check the path as received and its decoded/normalised form (e.g. '/%75sers' or '//users/' -> '/users'),
  // so an encoding the router resolves to a protected route cannot skip that route's rule. Both must pass.
  let first: AccessDecision | null = null;
  for (const path of accessPaths(pathname)) {
    const decision = decideOne(method, path, role, isServerAction);
    if (!decision.allow) return decision;
    first ??= decision;
  }
  return first ?? { allow: true, permission: null };
}

function decideOne(method: string, pathname: string, role: Role, isServerAction: boolean): AccessDecision {
  const isApi = pathname === '/api' || pathname.startsWith('/api/');
  const permission = isApi ? apiPermission(method, pathname) : pagePermission(pathname);
  if (!permission || can(role, permission)) return { allow: true, permission };
  return { allow: false, permission, respond: isApi || isServerAction ? 'json' : 'redirect' };
}

/**
 * The raw pathname plus its normalised form: percent-decoded, repeated slashes collapsed, trailing slash
 * removed. A pathname that cannot be decoded is only checked as is (the router cannot match it either).
 */
export function accessPaths(pathname: string): string[] {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return [pathname];
  }
  let normal = decoded.replace(/\/{2,}/g, '/');
  if (normal.length > 1) normal = normal.replace(/\/+$/, '') || '/';
  return normal === pathname ? [pathname] : [pathname, normal];
}
