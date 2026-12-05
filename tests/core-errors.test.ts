import { afterEach, describe, expect, it, vi } from 'vitest';
import { isUserFacingError, publicErrorMessage, publicErrorStatus, UserFacingError } from '@/lib/errors';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('UserFacingError', () => {
  it('keeps its message and status (default 400)', () => {
    const e = new UserFacingError('Paid invoices cannot be deleted.');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('UserFacingError');
    expect(e.status).toBe(400);
    expect(new UserFacingError('Not found', 404).status).toBe(404);
    expect(isUserFacingError(e)).toBe(true);
    expect(isUserFacingError(new Error('x'))).toBe(false);
    expect(isUserFacingError('x')).toBe(false);
  });

  it('passes through publicErrorMessage unchanged and is not logged', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(publicErrorMessage(new UserFacingError('Unknown status.'), 'Export failed', 'tax-export')).toBe('Unknown status.');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('publicErrorMessage for other errors', () => {
  it('hides the detail, adds a reference id and logs the detail with the same id', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = new Error('password authentication failed for user "crm"');
    const message = publicErrorMessage(err, 'Export failed', 'accountant-export');

    expect(message).toMatch(/^Export failed \(ref [0-9a-f]{8}\)$/);
    expect(message).not.toContain('password');

    expect(spy).toHaveBeenCalledTimes(1);
    const logged = String(spy.mock.calls[0][0]);
    const ref = /ref ([0-9a-f]{8})/.exec(message)![1];
    expect(logged).toContain(`[crm-error] ref=${ref} context=accountant-export`);
    expect(logged).toContain('Error: password authentication failed for user "crm"');
  });

  it('handles non-Error values', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(publicErrorMessage('boom', 'Save failed', 'ctx')).toMatch(/^Save failed \(ref [0-9a-f]{8}\)$/);
    expect(String(spy.mock.calls[0][0])).toMatch(/context=ctx boom$/);
  });

  it('uses a fresh reference id each time', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = publicErrorMessage(new Error('x'), 'F', 'c');
    const b = publicErrorMessage(new Error('x'), 'F', 'c');
    expect(a).not.toBe(b);
  });
});

describe('publicErrorStatus', () => {
  it('is the UserFacingError status, else 500', () => {
    expect(publicErrorStatus(new UserFacingError('x'))).toBe(400);
    expect(publicErrorStatus(new UserFacingError('x', 409))).toBe(409);
    expect(publicErrorStatus(new Error('x'))).toBe(500);
    expect(publicErrorStatus(null)).toBe(500);
  });
});
