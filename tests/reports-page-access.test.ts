// Report pages (goods / expenses / P&L): no session -> redirect to /login (back to the report)
// instead of the "no permission" panel; a signed-in user is returned for the role check.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ requirePagePermission: vi.fn(), getCurrentUser: vi.fn() }));
const nav = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { url });
  }),
}));
vi.mock('@/lib/session-server', () => session);
vi.mock('next/navigation', () => nav);

import { reportPageUser } from '@/lib/accounting/page-access';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('reportPageUser', () => {
  it('redirects to /login with the report as return path when there is no session', async () => {
    session.getCurrentUser.mockResolvedValue(null);
    await expect(reportPageUser('/reports/pnl')).rejects.toMatchObject({ url: '/login?next=%2Freports%2Fpnl' });
    expect(nav.redirect).toHaveBeenCalledWith('/login?next=%2Freports%2Fpnl');
  });

  it('returns the user (any role) so the page can show its no-permission panel itself', async () => {
    session.getCurrentUser.mockResolvedValue({ username: 'op', role: 'operator' });
    await expect(reportPageUser('/reports/goods')).resolves.toEqual({ username: 'op', role: 'operator' });
    expect(nav.redirect).not.toHaveBeenCalled();
  });
});
