// Limits for invoice uploads (app/api/tax/upload/route.ts). The upload form imports the
// constants and helpers below to check the same limits before sending; the server stays the authority.

export type UploadKind = 'pdf' | 'jpeg' | 'png' | 'webp';

export const UPLOAD_ACCEPT =
  '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp';

export const UPLOAD_TYPES_LABEL = 'PDF, PNG, JPG, WEBP';

/** The form sends one invoice per request; anything above this many files is refused outright. */
export const UPLOAD_MAX_FILES = 1;

const MIME_KINDS: Record<string, UploadKind> = {
  'application/pdf': 'pdf',
  'application/x-pdf': 'pdf',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/pjpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const EXTENSION_KINDS: Record<string, UploadKind> = {
  pdf: 'pdf',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  webp: 'webp',
};

/**
 * The kind the browser declared for the file: its MIME type, or its extension when the browser
 * sent no type (or the generic application/octet-stream). null = not an accepted type.
 */
export function declaredUploadKind(type: string, name: string): UploadKind | null {
  const mime = type.split(';')[0].trim().toLowerCase();
  if (mime && mime !== 'application/octet-stream') return MIME_KINDS[mime] ?? null;
  const ext = name.toLowerCase().split('.').pop() || '';
  return EXTENSION_KINDS[ext] ?? null;
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0) {
  return signature.every((b, i) => bytes[offset + i] === b);
}

/** The kind the first bytes of the file show (magic numbers). Pass at least the first 1024 bytes. */
export function sniffUploadKind(head: Uint8Array): UploadKind | null {
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  // RIFF....WEBP
  if (startsWith(head, [0x52, 0x49, 0x46, 0x46]) && startsWith(head, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  // %PDF- may follow a few junk bytes; readers accept it anywhere in the first 1024 bytes.
  const limit = Math.min(head.length, 1024) - 5;
  for (let i = 0; i <= limit; i += 1) {
    if (startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d], i)) return 'pdf';
  }
  return null;
}

function envInt(value: string | undefined, fallback: number, min: number, max: number) {
  const n = Number(value);
  return value && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** TAX_UPLOAD_MAX_MB: whole megabytes, 1..50, default 15. Server-side only. */
export function uploadMaxMb() {
  return envInt(process.env.TAX_UPLOAD_MAX_MB, 15, 1, 50);
}

/**
 * TAX_UPLOAD_TIMEOUT_MS: 5000..300000, default 180000. Server-side only. Long by default because the n8n
 * intake answers after OCR/extraction; a too-short timeout reports a failure while n8n still saves the invoice.
 */
export function uploadTimeoutMs() {
  return envInt(process.env.TAX_UPLOAD_TIMEOUT_MS, 180000, 5000, 300000);
}
