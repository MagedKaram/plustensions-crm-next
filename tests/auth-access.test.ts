import { describe, expect, it } from 'vitest';
import { accessPaths, decideAccess, type Role } from '@/lib/permissions';

const allow = (method: string, path: string, role: Role, action = false) => decideAccess(method, path, role, action).allow;

describe('decideAccess: pages', () => {
  it.each<[string, Role, boolean]>([
    ['/', 'operator', true],
    ['/', 'accountant', true],
    ['/invoices/2026-114', 'operator', true],
    ['/customers', 'accountant', true],
    ['/accountant', 'operator', true],
    ['/tax', 'operator', false],
    ['/tax', 'accountant', true],
    ['/tax/invoices/12', 'operator', false],
    ['/tax/upload', 'accountant', true],
    ['/tax/upload', 'operator', false],
    ['/bank', 'operator', false],
    ['/bank/5', 'accountant', true],
    ['/reports/goods', 'operator', false],
    ['/reports/goods', 'accountant', true],
    ['/reports/pnl', 'accountant', true],
    ['/periods', 'operator', false],
    ['/periods', 'accountant', true],
    ['/users', 'accountant', false],
    ['/users', 'operator', false],
    ['/users/maged', 'admin', true],
    ['/usersettings', 'operator', true], // a different page, not under /users
    ['/some-unlisted-page', 'operator', true],
  ])('GET %s as %s -> %s', (path, role, expected) => {
    expect(allow('GET', path, role)).toBe(expected);
  });

  it('admin may open every page', () => {
    for (const p of ['/', '/tax', '/bank', '/reports/pnl', '/periods', '/users', '/tax/upload']) expect(allow('GET', p, 'admin')).toBe(true);
  });

  it('a refused page navigation is a redirect, a refused server action is a JSON 403', () => {
    expect(decideAccess('GET', '/bank', 'operator', false)).toEqual({ allow: false, permission: 'accounting.view', respond: 'redirect' });
    expect(decideAccess('POST', '/bank', 'operator', true)).toEqual({ allow: false, permission: 'accounting.view', respond: 'json' });
  });

  it('a server action only needs the page view permission (the action checks the write itself)', () => {
    // An accountant may view /accountant and post its hand-off action; an operator may post on '/'.
    expect(allow('POST', '/accountant', 'accountant', true)).toBe(true);
    expect(allow('POST', '/', 'operator', true)).toBe(true);
    expect(allow('POST', '/tax/invoices/3', 'accountant', true)).toBe(true);
    // ...but not on a page the role cannot view at all.
    expect(allow('POST', '/users', 'operator', true)).toBe(false);
  });
});

describe('decideAccess: API', () => {
  it.each<[string, string, Role, boolean]>([
    ['GET', '/api/actions', 'accountant', true],
    ['POST', '/api/actions', 'accountant', false],
    ['POST', '/api/actions', 'operator', true],
    ['GET', '/api/invoices', 'accountant', true],
    ['DELETE', '/api/invoices/2026-1', 'operator', false],
    ['DELETE', '/api/invoices/2026-1', 'admin', true],
    ['POST', '/api/invoices/2026-1', 'operator', false],
    ['GET', '/api/invoices/export', 'operator', true],
    ['GET', '/api/customers', 'operator', true],
    ['GET', '/api/accountant/export', 'operator', true],
    ['POST', '/api/tax/upload', 'operator', false],
    ['POST', '/api/tax/upload', 'accountant', true],
    ['GET', '/api/tax/export', 'operator', false],
    ['GET', '/api/tax/export', 'accountant', true],
    ['GET', '/api/bank/export', 'accountant', true],
    ['GET', '/api/reports/pnl', 'operator', false],
    ['GET', '/api/users', 'accountant', false],
    ['GET', '/api/users', 'admin', true],
    ['GET', '/api/unknown', 'operator', true],
  ])('%s %s as %s -> %s', (method, path, role, expected) => {
    const decision = decideAccess(method, path, role);
    expect(decision.allow).toBe(expected);
    if (!decision.allow) expect(decision.respond).toBe('json');
  });
});

describe('decideAccess: encoded or unusual paths', () => {
  it.each<[string, string, Role, boolean]>([
    ['GET', '/%75sers', 'operator', false],
    ['GET', '/%75sers', 'admin', true],
    ['GET', '//users/', 'accountant', false],
    ['GET', '/b%61nk', 'operator', false],
    ['POST', '/api/t%61x/upload', 'operator', false],
    ['GET', '/%E0%A4%A', 'operator', true],
  ])('%s %s as %s -> %s', (method, path, role, expected) => {
    expect(decideAccess(method, path, role).allow).toBe(expected);
  });

  it('an encoded API path still answers JSON', () => {
    const decision = decideAccess('POST', '/api/t%61x/upload', 'operator');
    expect(decision.allow).toBe(false);
    if (!decision.allow) expect(decision.respond).toBe('json');
  });

  it('accessPaths returns the raw path and its normalised form', () => {
    expect(accessPaths('/users')).toEqual(['/users']);
    expect(accessPaths('/')).toEqual(['/']);
    expect(accessPaths('/%75sers')).toEqual(['/%75sers', '/users']);
    expect(accessPaths('//reports//pnl/')).toEqual(['//reports//pnl/', '/reports/pnl']);
    expect(accessPaths('/%E0%A4%A')).toEqual(['/%E0%A4%A']);
  });
});
