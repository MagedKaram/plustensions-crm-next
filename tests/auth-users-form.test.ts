import { describe, expect, it } from 'vitest';
import { keepValues } from '@/app/users/form-state';

describe('keepValues (users forms keep typed values on an error)', () => {
  it('returns a success result unchanged, without values or a form key', () => {
    const ok = { ok: true as const, message: 'Saved.' };
    expect(keepValues(ok, { username: 'sara' }, 'k1')).toBe(ok);
  });

  it('adds the non-secret values and a fresh form key to an error result', () => {
    const result = keepValues(
      { ok: false, error: 'The two passwords do not match.' },
      { username: 'sara', display_name: 'Sara B', role: 'accountant' },
      'k2',
    );
    expect(result).toEqual({
      ok: false,
      error: 'The two passwords do not match.',
      values: { username: 'sara', display_name: 'Sara B', role: 'accountant' },
      formKey: 'k2',
    });
  });

  it('never carries passwords or unknown fields, and caps the length', () => {
    const values = { username: 'x'.repeat(500), password: 'secret-password-1' } as unknown as Parameters<typeof keepValues>[1];
    const result = keepValues({ ok: false, error: 'bad' }, values, 'k3');
    expect(result.values).toEqual({ username: 'x'.repeat(200) });
    expect(JSON.stringify(result)).not.toContain('secret-password-1');
  });
});
