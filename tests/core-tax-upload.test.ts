import { afterEach, describe, expect, it, vi } from 'vitest';
import { declaredUploadKind, sniffUploadKind, uploadMaxMb, uploadTimeoutMs } from '@/lib/tax-upload';

afterEach(() => {
  vi.unstubAllEnvs();
});

const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p, 'latin1')] : p)));

describe('sniffUploadKind (magic bytes)', () => {
  it('detects PDF at the start', () => {
    expect(sniffUploadKind(bytes('%PDF-1.7\n'))).toBe('pdf');
  });

  it('detects PDF after a junk prefix within the first 1024 bytes', () => {
    expect(sniffUploadKind(bytes(new Array(100).fill(0x20), '%PDF-1.4'))).toBe('pdf');
    expect(sniffUploadKind(bytes(new Array(1019).fill(0x00), '%PDF-'))).toBe('pdf');
  });

  it('does not find PDF past the first 1024 bytes or without the dash', () => {
    expect(sniffUploadKind(bytes(new Array(1020).fill(0x00), '%PDF-'))).toBeNull();
    expect(sniffUploadKind(bytes('%PDF1.4'))).toBeNull();
  });

  it('detects JPEG, PNG and WEBP', () => {
    expect(sniffUploadKind(bytes([0xff, 0xd8, 0xff, 0xe0], 'JFIF'))).toBe('jpeg');
    expect(sniffUploadKind(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).toBe('png');
    expect(sniffUploadKind(bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 '))).toBe('webp');
  });

  it('returns null for unknown or truncated data', () => {
    expect(sniffUploadKind(new Uint8Array())).toBeNull();
    expect(sniffUploadKind(bytes('GIF89a'))).toBeNull();
    expect(sniffUploadKind(bytes('<html><body>'))).toBeNull();
    expect(sniffUploadKind(bytes('PK', [3, 4]))).toBeNull();
    expect(sniffUploadKind(bytes([0xff, 0xd8]))).toBeNull();
    expect(sniffUploadKind(bytes([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(sniffUploadKind(bytes('RIFF', [0, 0, 0, 0], 'WAVE'))).toBeNull();
  });
});

describe('declaredUploadKind', () => {
  it.each([
    ['application/pdf', 'x.bin', 'pdf'],
    ['application/x-pdf', '', 'pdf'],
    ['Application/PDF; charset=binary', '', 'pdf'],
    ['image/jpeg', '', 'jpeg'],
    ['image/jpg', '', 'jpeg'],
    ['image/pjpeg', '', 'jpeg'],
    ['image/png', 'invoice.pdf', 'png'],
    ['image/webp', '', 'webp'],
    ['image/gif', 'invoice.pdf', null],
    ['text/html', 'invoice.pdf', null],
  ])('by MIME %j (name %j) -> %j', (type, name, expected) => {
    expect(declaredUploadKind(type, name)).toBe(expected);
  });

  it.each([
    ['', 'invoice.PDF', 'pdf'],
    ['', 'scan.jpg', 'jpeg'],
    ['', 'scan.JPEG', 'jpeg'],
    ['', 'scan.png', 'png'],
    ['', 'scan.webp', 'webp'],
    ['application/octet-stream', 'a.b.pdf', 'pdf'],
    ['', 'scan.gif', null],
    ['', 'noextension', null],
    ['', '', null],
    ['', 'pdf', 'pdf'],
  ])('by extension when there is no MIME %j (name %j) -> %j', (type, name, expected) => {
    expect(declaredUploadKind(type, name)).toBe(expected);
  });
});

describe('upload env limits', () => {
  it('TAX_UPLOAD_MAX_MB: integer 1..50, default 15', () => {
    vi.stubEnv('TAX_UPLOAD_MAX_MB', '');
    expect(uploadMaxMb()).toBe(15);
    for (const [raw, want] of [['1', 1], ['50', 50], ['20', 20], ['0', 15], ['51', 15], ['2.5', 15], ['abc', 15], ['-3', 15]] as const) {
      vi.stubEnv('TAX_UPLOAD_MAX_MB', raw);
      expect(uploadMaxMb()).toBe(want);
    }
  });

  it('TAX_UPLOAD_TIMEOUT_MS: integer 5000..300000, default 180000', () => {
    vi.stubEnv('TAX_UPLOAD_TIMEOUT_MS', '');
    expect(uploadTimeoutMs()).toBe(180000);
    for (const [raw, want] of [['5000', 5000], ['300000', 300000], ['60000', 60000], ['4999', 180000], ['300001', 180000], ['1e4', 10000], ['x', 180000]] as const) {
      vi.stubEnv('TAX_UPLOAD_TIMEOUT_MS', raw);
      expect(uploadTimeoutMs()).toBe(want);
    }
  });
});
