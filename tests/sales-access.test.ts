import { describe, expect, it } from 'vitest';
import { activeItem, bottomItems, canOpen, navFor } from '@/lib/nav';
import { ROLES, can, decideAccess, pagePermission, permissionsFor, type Role } from '@/lib/permissions';

describe('sales.view permission', () => {
  it('is granted to exactly the roles that may view customers', () => {
    for (const role of ROLES) expect(can(role, 'sales.view')).toBe(can(role, 'customers.view'));
    expect(ROLES.filter((role) => can(role, 'sales.view'))).toEqual(['admin', 'operator', 'accountant']);
    expect(can(null, 'sales.view')).toBe(false);
  });

  it('guards every /sales page and nothing else', () => {
    expect(pagePermission('/sales')).toBe('sales.view');
    expect(pagePermission('/sales/customers')).toBe('sales.view');
    expect(pagePermission('/sales/products')).toBe('sales.view');
    expect(pagePermission('/sales/products/family')).toBe('sales.view');
    expect(pagePermission('/salesman')).toBeNull();
    expect(pagePermission('/customers/DEV1001')).toBe('customers.view');
  });

  it.each<[string, Role, boolean]>([
    ['/sales', 'admin', true],
    ['/sales', 'operator', true],
    ['/sales', 'accountant', true],
    ['/sales/customers', 'operator', true],
    ['/sales/products', 'accountant', true],
    ['/sales/products/family', 'operator', true],
    ['/%73ales/customers', 'operator', true],
  ])('GET %s as %s -> %s', (path, role, expected) => {
    expect(decideAccess('GET', path, role).allow).toBe(expected);
  });

  it('lists sales.view in each role permission list and guards /api/sales', () => {
    for (const role of ROLES) expect(permissionsFor(role)).toContain('sales.view');
    expect(decideAccess('GET', '/api/sales/customers', 'accountant')).toEqual({ allow: true, permission: 'sales.view' });
  });
});

describe('Sales in the navigation', () => {
  it.each<Role>(['admin', 'operator', 'accountant'])('%s sees Sales with its three tabs', (role) => {
    const item = navFor(role).flatMap((s) => s.items).find((i) => i.href === '/sales');
    expect(item?.label).toBe('Sales');
    expect(item?.icon).toBe('trend');
    expect(item?.tabs?.map((t) => [t.href, t.label])).toEqual([
      ['/sales', 'Overview'],
      ['/sales/customers', 'Customers'],
      ['/sales/products', 'Products'],
    ]);
    expect(canOpen(role, '/sales/customers?status=due')).toBe(true);
  });

  it('the Sales item is active on every sales page; each tab only on its own page', () => {
    const sections = navFor('operator');
    for (const path of ['/sales', '/sales/customers', '/sales/products', '/sales/products/family']) expect(activeItem(sections, path)?.href).toBe('/sales');
    // The money-in Customers item stays active for the CRM customer pages.
    expect(activeItem(sections, '/customers/DEV1001')?.href).toBe('/customers');
    const tabs = sections.flatMap((s) => s.items).find((i) => i.href === '/sales')!.tabs!;
    expect(tabs.filter((t) => t.match('/sales')).map((t) => t.label)).toEqual(['Overview']);
    expect(tabs.filter((t) => t.match('/sales/customers')).map((t) => t.label)).toEqual(['Customers']);
    expect(tabs.filter((t) => t.match('/sales/products/family')).map((t) => t.label)).toEqual(['Products']);
  });

  // Changed on purpose in Today v2: Today takes the place of "Needs a call" for admin and operator.
  it('the phone bottom bar: Today replaces Needs a call for admin and operator, the accountant keeps it', () => {
    expect(bottomItems(navFor('admin')).map((i) => i.href)).toEqual(['/', '/customers', '/today', '/reports/pnl']);
    expect(bottomItems(navFor('accountant')).map((i) => i.href)).toEqual(['/', '/customers', '/accountant', '/reports/pnl']);
    // An operator cannot open P&L; the free fourth place goes to the first other item, Needs a call.
    expect(bottomItems(navFor('operator')).map((i) => i.href)).toEqual(['/', '/customers', '/today', '/accountant']);
  });
});
