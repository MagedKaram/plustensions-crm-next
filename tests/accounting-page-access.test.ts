// lib/accounting/page-access.ts: accounting page renders redirect (requirePagePermission) instead of
// throwing 401/403 into app/error.tsx; return paths for /login?next=.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ requirePagePermission: vi.fn(), getCurrentUser: vi.fn() }));
vi.mock('@/lib/session-server', () => session);
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

import { EXPENSES, GOODS } from '@/lib/accounting/kinds';
import {
  loginHref,
  recordDetailReturnPath,
  recordListReturnPath,
  requireAccountingPage,
  taxOverviewReturnPath,
} from '@/lib/accounting/page-access';
import { readListState } from '@/lib/accounting/list-params';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('requireAccountingPage', () => {
  it('uses requirePagePermission(accounting.view, nextPath) and returns its user', async () => {
    session.requirePagePermission.mockResolvedValue({ username: 'ann', role: 'accountant' });
    await expect(requireAccountingPage('/periods')).resolves.toEqual({ username: 'ann', role: 'accountant' });
    expect(session.requirePagePermission).toHaveBeenCalledWith('accounting.view', '/periods');
  });

  it('a redirect (signed out / disabled) propagates instead of an error page', async () => {
    const redirected = new Error('NEXT_REDIRECT');
    session.requirePagePermission.mockRejectedValue(redirected);
    await expect(requireAccountingPage('/tax')).rejects.toBe(redirected);
  });
});

describe('return paths', () => {
  it('list pages keep their filters', () => {
    expect(recordListReturnPath(GOODS, readListState({ q: 'acme', page: '2' }))).toBe('/tax/invoices?q=acme&page=2');
    expect(recordListReturnPath(EXPENSES, readListState({}))).toBe('/bank');
  });

  it('detail pages encode the raw id segment', () => {
    expect(recordDetailReturnPath(GOODS, '42')).toBe('/tax/invoices/42');
    expect(recordDetailReturnPath(EXPENSES, '4 2/x')).toBe('/bank/4%202%2Fx');
  });

  it('/tax keeps include=all', () => {
    expect(taxOverviewReturnPath('all')).toBe('/tax?include=all');
    expect(taxOverviewReturnPath('bookable')).toBe('/tax');
  });

  it('loginHref encodes the return path', () => {
    expect(loginHref('/tax/invoices?q=a&page=2')).toBe('/login?next=%2Ftax%2Finvoices%3Fq%3Da%26page%3D2');
  });
});
