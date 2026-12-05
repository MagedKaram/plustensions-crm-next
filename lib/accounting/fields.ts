// Editable fields of a Goods / Expense record: definitions, form parsing, change detection and
// the total check. Pure module (no DB, no Next imports), unit-tested in tests/accounting-fields.test.ts.
//
// Only fields whose column exists in the table are ever written (columns are probed, see
// columns.ts), and only fields that were actually sent with the form are looked at.

export const RECORD_STATUSES = ['success', 'manual_review', 'duplicate'] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];

export const STATUS_LABELS: Record<RecordStatus, string> = {
  success: 'Success',
  manual_review: 'Manual review',
  duplicate: 'Duplicate',
};

export function isRecordStatus(value: unknown): value is RecordStatus {
  return typeof value === 'string' && (RECORD_STATUSES as readonly string[]).includes(value);
}

export type FieldType = 'date' | 'text' | 'currency' | 'amount' | 'status' | 'longtext';

export type FieldDef = {
  name: string;
  label: string;
  type: FieldType;
  /** Max characters for text fields. */
  maxLength?: number;
  /** 'extracted' = data read from the document, 'review' = workflow fields. */
  group: 'extracted' | 'review';
};

/** Every field the CRM may change, in SET order. */
export const FIELD_DEFS: readonly FieldDef[] = [
  { name: 'invoice_date', label: 'Invoice date', type: 'date', group: 'extracted' },
  { name: 'company_name', label: 'Company', type: 'text', maxLength: 200, group: 'extracted' },
  { name: 'invoice_number', label: 'Invoice number', type: 'text', maxLength: 100, group: 'extracted' },
  { name: 'vat_number', label: 'VAT number', type: 'text', maxLength: 50, group: 'extracted' },
  { name: 'currency', label: 'Currency', type: 'currency', group: 'extracted' },
  { name: 'subtotal_excl_vat', label: 'Subtotal (excl. VAT)', type: 'amount', group: 'extracted' },
  { name: 'vat_amount', label: 'VAT amount', type: 'amount', group: 'extracted' },
  { name: 'shipping_amount', label: 'Shipping', type: 'amount', group: 'extracted' },
  { name: 'discount_amount', label: 'Discount', type: 'amount', group: 'extracted' },
  { name: 'total_amount', label: 'Total (incl. VAT)', type: 'amount', group: 'extracted' },
  { name: 'vat_rate', label: 'VAT rate', type: 'text', maxLength: 20, group: 'extracted' },
  { name: 'category', label: 'Category', type: 'text', maxLength: 100, group: 'extracted' },
  { name: 'payment_method', label: 'Payment method', type: 'text', maxLength: 50, group: 'extracted' },
  { name: 'payment_reference', label: 'Payment reference', type: 'text', maxLength: 200, group: 'extracted' },
  { name: 'status', label: 'Status', type: 'status', group: 'review' },
  { name: 'notes', label: 'Notes', type: 'longtext', maxLength: 5000, group: 'review' },
  { name: 'review_reason', label: 'Review reason', type: 'longtext', maxLength: 2000, group: 'review' },
];

export const EDITABLE_FIELDS: readonly string[] = FIELD_DEFS.map((def) => def.name);

export type FieldValue = string | null;

/** Parsed values per column name (a key that is present is written, null writes NULL). */
export type RecordPatch = Partial<Record<string, FieldValue>>;

type Parsed = { ok: true; value: FieldValue } | { ok: false; error: string };

const MIN_YEAR = 1900;
const MAX_YEAR = 2200;

/** 'YYYY-MM-DD' when it is a real calendar date (years 1900..2200), else null. */
export function parseIsoDate(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const year = Number(m[1]);
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  const d = new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[3])));
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  return d.toISOString().slice(0, 10) === iso ? iso : null;
}

/**
 * Money typed by a person: optional minus, up to 10 digits, optional decimal comma or dot with
 * 1-2 decimals ('1234,5', '1234.50', '-12'). Thousands separators are refused (is '1.234' a
 * thousand or one euro?). Returns a fixed 2-decimal string ('1234.50'), '' -> null,
 * undefined when invalid. No floating point is involved.
 */
export function parseAmountInput(raw: string): string | null | undefined {
  const s = raw.trim().replace(/\s+/g, '');
  if (!s) return null;
  const m = /^(-?)(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return undefined;
  const whole = m[2].replace(/^0+(?=\d)/, '');
  const cents = (m[3] || '').padEnd(2, '0');
  const isZero = /^0+$/.test(whole) && cents === '00';
  return `${m[1] && !isZero ? '-' : ''}${whole}.${cents}`;
}

/** Parses one form value for `def`. */
export function parseFieldValue(def: FieldDef, raw: string): Parsed {
  const text = raw.trim();

  switch (def.type) {
    case 'date': {
      if (!text) return { ok: true, value: null };
      const iso = parseIsoDate(text);
      return iso ? { ok: true, value: iso } : { ok: false, error: `${def.label} must be a date as YYYY-MM-DD.` };
    }
    case 'currency': {
      if (!text) return { ok: true, value: null };
      return /^[A-Za-z]{3}$/.test(text)
        ? { ok: true, value: text.toUpperCase() }
        : { ok: false, error: `${def.label} must be a 3-letter code such as EUR.` };
    }
    case 'amount': {
      const value = parseAmountInput(text);
      return value === undefined
        ? { ok: false, error: `${def.label} must be a number with at most 2 decimals, for example 1234,50.` }
        : { ok: true, value };
    }
    case 'status':
      return isRecordStatus(text)
        ? { ok: true, value: text }
        : { ok: false, error: `${def.label} must be one of: ${RECORD_STATUSES.join(', ')}.` };
    case 'text': {
      if (def.maxLength && text.length > def.maxLength) {
        return { ok: false, error: `${def.label} is too long (max ${def.maxLength} characters).` };
      }
      return { ok: true, value: text || null };
    }
    case 'longtext': {
      if (def.maxLength && text.length > def.maxLength) {
        return { ok: false, error: `${def.label} is too long (max ${def.maxLength} characters).` };
      }
      // Notes and review reason were always stored as '' when empty; keep that.
      return { ok: true, value: text };
    }
  }
}

/**
 * Reads the editable fields from a form. `get(name)` returns null when the form did not send the
 * field; such fields, and fields whose column does not exist, are left out of the patch. With
 * `record` (the stored row), fields the user did not touch are left out too.
 */
export function parseRecordForm(
  get: (name: string) => string | null,
  columns: ReadonlySet<string>,
  record?: Record<string, unknown>,
): { patch: RecordPatch; errors: string[] } {
  const patch: RecordPatch = {};
  const errors: string[] = [];

  for (const def of FIELD_DEFS) {
    if (!columns.has(def.name)) continue;
    const raw = get(def.name);
    if (raw === null) continue;
    // Empty status = "keep the current status" (offered when the stored one is not whitelisted).
    if (def.type === 'status' && raw.trim() === '') continue;
    // Untouched field (still what the form was pre-filled with): neither validated nor written, so
    // a stored value the parser would refuse ('12.345') never blocks saving other fields.
    if (record && raw.trim() === inputValue(def, record[def.name]).trim()) continue;
    const parsed = parseFieldValue(def, raw);
    if (parsed.ok) patch[def.name] = parsed.value;
    else errors.push(parsed.error);
  }

  return { patch, errors };
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * A DATE value as 'YYYY-MM-DD'. node-pg parses DATE as local midnight, so a Date uses its local
 * parts (toISOString would shift it a day back east of UTC). Strings keep their first 10 chars.
 */
export function isoDateValue(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`;
  }
  const s = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
}

/** Comparable text of a stored or parsed value ('' and null are the same: nothing). */
export function comparableValue(def: FieldDef, value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  switch (def.type) {
    case 'date':
      return isoDateValue(value);
    case 'amount': {
      const n = Number(value);
      return Number.isFinite(n) ? n.toFixed(2) : String(value);
    }
    case 'currency':
      return String(value).trim().toUpperCase();
    default:
      return String(value);
  }
}

/** Value shown in an input for a stored value ('' when empty). */
export function inputValue(def: FieldDef, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (def.type === 'date') return isoDateValue(value) ?? '';
  return String(value);
}

/** Browser-side pattern of an amount input (same rule as parseAmountInput). */
export const AMOUNT_INPUT_PATTERN = '-?[0-9]{1,10}([.,][0-9]{1,2})?';
const AMOUNT_INPUT_RE = new RegExp(`^(?:${AMOUNT_INPUT_PATTERN})$`);

/**
 * The pattern attribute for an amount input pre-filled with `prefilled`, or undefined when the
 * stored value itself does not match it ('12.345'): the browser would otherwise refuse to submit
 * the form even when the user did not touch that field (the server skips untouched fields).
 */
export function amountInputPattern(prefilled: string): string | undefined {
  const s = prefilled.trim();
  return !s || AMOUNT_INPUT_RE.test(s) ? AMOUNT_INPUT_PATTERN : undefined;
}

export type FieldChange = { from: string | null; to: string | null };

/** The patch fields that differ from the stored record, as { field: { from, to } }. */
export function diffPatch(record: Record<string, unknown>, patch: RecordPatch): Record<string, FieldChange> {
  const changes: Record<string, FieldChange> = {};
  for (const def of FIELD_DEFS) {
    if (!(def.name in patch)) continue;
    const from = comparableValue(def, record[def.name]);
    const to = comparableValue(def, patch[def.name]);
    if (from !== to) changes[def.name] = { from, to };
  }
  return changes;
}

export type TotalCheck = { expected: number; total: number; difference: number };

const TOTAL_TOLERANCE = 0.02;

function amountOf(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Checks total = subtotal + VAT + shipping - discount (within 0.02). Returns null when it adds up
 * or cannot be checked (no subtotal or no total); otherwise the numbers for a warning.
 * Missing VAT, shipping and discount count as 0.
 */
export function totalMismatch(values: Record<string, unknown>): TotalCheck | null {
  const subtotal = amountOf(values.subtotal_excl_vat);
  const total = amountOf(values.total_amount);
  if (subtotal === null || total === null) return null;

  const cents = (n: number | null) => Math.round((n ?? 0) * 100);
  const expectedCents =
    cents(subtotal) + cents(amountOf(values.vat_amount)) + cents(amountOf(values.shipping_amount)) - cents(amountOf(values.discount_amount));
  const differenceCents = cents(total) - expectedCents;

  if (Math.abs(differenceCents) <= Math.round(TOTAL_TOLERANCE * 100)) return null;

  return { expected: expectedCents / 100, total: cents(total) / 100, difference: differenceCents / 100 };
}

/** Warning text for a total mismatch. */
export function totalMismatchMessage(check: TotalCheck): string {
  return `The total (${check.total.toFixed(2)}) does not match subtotal + VAT + shipping - discount (${check.expected.toFixed(2)}); difference ${check.difference.toFixed(2)}.`;
}
