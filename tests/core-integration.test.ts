import { describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('server-only', () => ({}));

import { currencyGroup, currencyGroupSql, money, moneyByCurrency, normalizeCurrency, sumByCurrency } from '@/lib/format';
import { reportCurrency, reportCurrencySql } from '@/lib/btw';
import { actorFor } from '@/lib/session-server';
import { eventLabel } from '@/lib/invoice-detail';
import { usernameError } from '@/lib/users';

describe('currency groups are shared by every page', () => {
  it('never folds an unknown currency into EUR', () => {
    expect(normalizeCurrency('$')).toBe('$');
    expect(normalizeCurrency('usd')).toBe('USD');
    expect(normalizeCurrency(' eur ')).toBe('EUR');
    expect(normalizeCurrency('')).toBe('EUR');
    expect(normalizeCurrency(null)).toBe('EUR');
    expect(normalizeCurrency('€')).toBe('EUR');
  });

  it('keeps "$" amounts apart from EUR in totals', () => {
    const totals = sumByCurrency([
      { currency: 'EUR', amount: '10' },
      { currency: '$', amount: '5' },
      { currency: null, amount: 1 },
    ]);
    expect(totals).toEqual([
      { currency: 'EUR', amount: 11 },
      { currency: '$', amount: 5 },
    ]);
    expect(moneyByCurrency([{ currency: '$', amount: '5' }])).toBe('$ 5,00');
    expect(money('1234.5', 'usd')).toBe('USD 1.234,50');
  });

  it('reports use the same grouping as the rest of the app', () => {
    expect(reportCurrency).toBe(currencyGroup);
    expect(reportCurrencySql('currency')).toBe(currencyGroupSql('currency'));
  });
});

describe('actorFor', () => {
  it('sends the username when n8n accepts it', () => {
    expect(actorFor({ username: 'maged.k', role: 'admin' })).toBe('crm:maged.k');
  });

  it('turns any username into an actor n8n accepts', () => {
    const ok = /^crm:[A-Za-z0-9._@-]{1,60}$/;
    expect(actorFor({ username: 'Maged Karam', role: 'admin' })).toBe('crm:Maged_Karam');
    expect(actorFor({ username: 'x'.repeat(61), role: 'admin' })).toBe('crm:' + 'x'.repeat(60));
    for (const name of ['Maged Karam', 'é', 'a/b', 'x'.repeat(200)]) expect(actorFor({ username: name, role: 'admin' })).toMatch(ok);
    expect(actorFor(null)).toBe('crm');
  });
});

describe('timeline labels', () => {
  it('labels the delete timeout event', () => {
    expect(eventLabel('delete_unconfirmed')).toBe('Delete not confirmed (n8n timeout)');
  });
});

describe('env admin actor is reserved', () => {
  it('refuses a named user whose actor would equal the env admin actor', () => {
    const before = process.env.CRM_USERNAME;
    process.env.CRM_USERNAME = 'Maged Karam';
    try {
      expect(usernameError('maged_karam')).toMatch(/env admin/);
      expect(usernameError('maged.karam')).toBeNull();
    } finally {
      if (before === undefined) delete process.env.CRM_USERNAME;
      else process.env.CRM_USERNAME = before;
    }
  });
});
