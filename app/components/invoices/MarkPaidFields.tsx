'use client';

import { useId } from 'react';
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS, PAYMENT_NOTE_MAX, type PaymentMethod } from '@/lib/action-completion';
import { todayIso } from '@/lib/format';

export type MarkPaidValues = { paid_at: string; payment_method: PaymentMethod; payment_note: string };

/** Defaults of the Mark paid dialog: today in Europe/Amsterdam, bank transfer, no note. */
export function defaultMarkPaidValues(): MarkPaidValues {
  return { paid_at: todayIso(), payment_method: 'bank', payment_note: '' };
}

/** Paid date, method and note fields of the Mark paid dialogs (single row and bulk). */
export function MarkPaidFields({
  values,
  onChange,
  disabled = false,
}: {
  values: MarkPaidValues;
  onChange: (values: MarkPaidValues) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const today = todayIso();
  return (
    <div>
      <div className="field">
        <label htmlFor={`${id}-date`}>Paid on</label>
        <input
          id={`${id}-date`}
          type="date"
          required
          min="2000-01-01"
          max={today}
          value={values.paid_at}
          disabled={disabled}
          onChange={(event) => onChange({ ...values, paid_at: event.target.value })}
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-method`}>Payment method</label>
        <select
          id={`${id}-method`}
          value={values.payment_method}
          disabled={disabled}
          onChange={(event) => onChange({ ...values, payment_method: event.target.value as PaymentMethod })}
        >
          {PAYMENT_METHODS.map((method) => (
            <option key={method} value={method}>{PAYMENT_METHOD_LABELS[method]}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-note`}>Note (optional)</label>
        <textarea
          id={`${id}-note`}
          maxLength={PAYMENT_NOTE_MAX}
          value={values.payment_note}
          disabled={disabled}
          aria-describedby={`${id}-note-hint`}
          onChange={(event) => onChange({ ...values, payment_note: event.target.value })}
        />
        <span className="sub" id={`${id}-note-hint`}>{values.payment_note.length}/{PAYMENT_NOTE_MAX} characters</span>
      </div>
    </div>
  );
}
