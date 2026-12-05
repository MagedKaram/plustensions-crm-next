// lib/periods.ts (quarters and lock rules) and lib/audit.ts, with lib/db mocked.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => db);

import { describeAuditDetails, listAudit, recordAudit } from '@/lib/audit';
import {
  assertDatesUnlocked,
  isFuturePeriod,
  isLocked,
  listPeriodLocks,
  lockedMessage,
  lockedPeriodsAmong,
  lockPeriod,
  quarterOf,
  quarterRange,
  recentQuarters,
  unlockPeriod,
} from '@/lib/periods';

const missingTable = Object.assign(new Error('relation "accounting_period_locks" does not exist'), { code: '42P01' });

beforeEach(() => {
  vi.clearAllMocks();
  db.query.mockResolvedValue([]);
});

describe('quarters', () => {
  it('quarterOf', () => {
    expect(quarterOf('2026-01-01')).toBe('2026-Q1');
    expect(quarterOf('2026-03-31')).toBe('2026-Q1');
    expect(quarterOf('2026-04-01')).toBe('2026-Q2');
    expect(quarterOf('2026-09-30T23:00:00Z')).toBe('2026-Q3');
    expect(quarterOf('2026-12-31')).toBe('2026-Q4');
    expect(quarterOf(new Date(2026, 6, 1))).toBe('2026-Q3');
    expect(quarterOf(null)).toBeNull();
    expect(quarterOf('')).toBeNull();
    expect(quarterOf('2026-13-01')).toBeNull();
    expect(quarterOf('garbage')).toBeNull();
  });

  it('quarterRange is half-open', () => {
    expect(quarterRange('2026-Q1')).toEqual({ from: '2026-01-01', to: '2026-04-01' });
    expect(quarterRange('2026-Q3')).toEqual({ from: '2026-07-01', to: '2026-10-01' });
    expect(quarterRange('2026-Q4')).toEqual({ from: '2026-10-01', to: '2027-01-01' });
    expect(() => quarterRange('2026-Q5')).toThrow('Unknown period');
  });

  it('recent quarters, newest first, across years', () => {
    expect(recentQuarters(8, '2026-12-05')).toEqual([
      '2026-Q4', '2026-Q3', '2026-Q2', '2026-Q1', '2025-Q4', '2025-Q3', '2025-Q2', '2025-Q1',
    ]);
    expect(recentQuarters(2, '2026-01-15')).toEqual(['2026-Q1', '2025-Q4']);
  });

  it('future quarters', () => {
    expect(isFuturePeriod('2027-Q1', '2026-12-05')).toBe(true);
    expect(isFuturePeriod('2026-Q4', '2026-12-05')).toBe(false);
    expect(isFuturePeriod('2025-Q4', '2026-12-05')).toBe(false);
  });
});

describe('lock overlap rules', () => {
  const locked = new Set(['2026-Q2']);

  it('old or new date in a locked quarter is a hit', () => {
    expect(lockedPeriodsAmong(['2026-05-10', '2026-07-01'], locked)).toEqual(['2026-Q2']);
    expect(lockedPeriodsAmong(['2026-07-01', '2026-04-01'], locked)).toEqual(['2026-Q2']);
    expect(lockedPeriodsAmong(['2026-07-01', '2026-03-31'], locked)).toEqual([]);
    expect(lockedPeriodsAmong([null, undefined, ''], locked)).toEqual([]);
    expect(lockedPeriodsAmong(['2026-04-02', '2026-06-30'], locked)).toEqual(['2026-Q2']);
    expect(lockedPeriodsAmong(['2026-04-02', '2025-01-01'], new Set(['2026-Q2', '2025-Q1']))).toEqual(['2025-Q1', '2026-Q2']);
  });

  it('message names the periods', () => {
    expect(lockedMessage(['2026-Q2'])).toContain('The period 2026-Q2 is locked');
    expect(lockedMessage(['2025-Q1', '2026-Q2'])).toContain('2025-Q1, 2026-Q2 are locked');
  });

  it('assertDatesUnlocked queries only the quarters involved and refuses with 409', async () => {
    db.query.mockResolvedValueOnce([{ period: '2026-Q2' }]);
    await expect(assertDatesUnlocked(['2026-05-01', '2026-08-01'])).rejects.toMatchObject({ status: 409 });
    expect(db.query.mock.calls[0][1]).toEqual([['2026-Q2', '2026-Q3']]);
  });

  it('no dates: no query; missing table: unlocked; other errors propagate', async () => {
    await assertDatesUnlocked([null, '']);
    expect(db.query).not.toHaveBeenCalled();

    db.query.mockRejectedValueOnce(missingTable);
    await expect(assertDatesUnlocked(['2026-05-01'])).resolves.toBeUndefined();

    db.query.mockRejectedValueOnce(new Error('connection refused'));
    await expect(assertDatesUnlocked(['2026-05-01'])).rejects.toThrow('connection refused');
  });
});

describe('lock table access', () => {
  it('list / isLocked degrade before migration 002', async () => {
    db.query.mockRejectedValueOnce(missingTable);
    expect(await listPeriodLocks()).toEqual({ available: false, locks: [] });
    db.query.mockRejectedValueOnce(missingTable);
    expect(await isLocked('2026-Q1')).toBe(false);
    expect(await isLocked('nope')).toBe(false);
  });

  it('lock: validates, refuses future and already locked, audits', async () => {
    await expect(lockPeriod('2026-Q9', 'a')).rejects.toThrow('Unknown period');
    await expect(lockPeriod('2999-Q1', 'a')).rejects.toThrow('has not started');

    db.query.mockResolvedValueOnce([]);
    await expect(lockPeriod('2025-Q1', 'crm:ann')).rejects.toThrow('already locked');

    db.query.mockResolvedValueOnce([{ period: '2025-Q2' }]).mockResolvedValueOnce([]);
    await lockPeriod('2025-Q2', 'crm:ann', '  filed with the tax office ');
    expect(db.query.mock.calls.at(-2)![1]).toEqual(['2025-Q2', 'crm:ann', 'filed with the tax office']);
    const auditCall = db.query.mock.calls.at(-1)!;
    expect(String(auditCall[0])).toContain('INSERT INTO crm_audit_log');
    expect(auditCall[1]).toEqual(['period_lock', '2025-Q2', 'lock', 'crm:ann', JSON.stringify({ note: 'filed with the tax office' })]);
  });

  it('lock / unlock explain a missing table', async () => {
    db.query.mockRejectedValueOnce(missingTable);
    await expect(lockPeriod('2025-Q2', 'a')).rejects.toThrow('migration 002');
    db.query.mockRejectedValueOnce(missingTable);
    await expect(unlockPeriod('2025-Q2', 'a')).rejects.toThrow('migration 002');
  });

  it('unlock: refuses when not locked, audits the old lock', async () => {
    db.query.mockResolvedValueOnce([]);
    await expect(unlockPeriod('2025-Q2', 'a')).rejects.toThrow('is not locked');

    db.query.mockResolvedValueOnce([{ period: '2025-Q2', locked_at: new Date('2026-01-02T10:00:00Z'), locked_by: 'crm:bob', note: null }]);
    await unlockPeriod('2025-Q2', 'crm:ann');
    expect(db.query.mock.calls.at(-1)![1]).toEqual([
      'period_lock', '2025-Q2', 'unlock', 'crm:ann',
      JSON.stringify({ was_locked_by: 'crm:bob', was_locked_at: '2026-01-02T10:00:00.000Z' }),
    ]);
  });
});

describe('audit', () => {
  it('is best effort', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.query.mockRejectedValueOnce(missingTable);
    expect(await recordAudit('goods', 1, 'edit', 'a')).toBe(false);
    expect(error).not.toHaveBeenCalled();
    db.query.mockRejectedValueOnce(new Error('boom'));
    expect(await recordAudit('goods', 1, 'edit', 'a')).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    db.query.mockRejectedValueOnce(new Error('boom'));
    expect(await listAudit('goods', 1)).toEqual([]);
    error.mockRestore();
  });

  it('describes changes', () => {
    expect(
      describeAuditDetails({ changes: { status: { from: 'duplicate', to: 'success' }, notes: { from: null, to: 'x'.repeat(50) } }, reason: 'dup' }),
    ).toBe('status: duplicate -> success; notes changed; reason: dup');
    expect(describeAuditDetails(null)).toBe('');
  });
});
