import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryMock = vi.fn();
vi.mock('@/lib/db', () => ({ query: (...args: unknown[]) => queryMock(...args) }));

import { recordInvoiceEvent } from '@/lib/events';

beforeEach(() => {
  queryMock.mockReset();
});

describe('recordInvoiceEvent', () => {
  it("defaults the actor to 'crm' and keeps source 'crm'", async () => {
    queryMock.mockResolvedValue([]);
    await recordInvoiceEvent('2026-1', 'accountant_handoff');
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain("VALUES ($1, $2, 'crm', $3, $4::jsonb)");
    expect(params).toEqual(['2026-1', 'accountant_handoff', 'crm', '{}']);
  });

  it('stores the given actor and details', async () => {
    queryMock.mockResolvedValue([]);
    await recordInvoiceEvent('2026-2', 'delete_failed', { error: 'x' }, 'crm:maria');
    expect(queryMock.mock.calls[0][1]).toEqual(['2026-2', 'delete_failed', 'crm:maria', '{"error":"x"}']);
  });

  it('is best effort: DB errors are swallowed and empty input writes nothing', async () => {
    queryMock.mockRejectedValue(new Error('relation "invoice_events" does not exist'));
    await expect(recordInvoiceEvent('2026-3', 'snoozed', {}, 'crm:x')).resolves.toBeUndefined();
    queryMock.mockReset();
    await recordInvoiceEvent('', 'snoozed');
    await recordInvoiceEvent('2026-4', '');
    expect(queryMock).not.toHaveBeenCalled();
  });
});
