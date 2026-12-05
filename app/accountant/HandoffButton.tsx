'use client';

import { useState, useTransition } from 'react';
import { setHandoffAction } from './actions';

export function HandoffButton({ invoiceNumber, handedOver }: { invoiceNumber: string; handedOver: boolean }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const label = handedOver
    ? `Undo accountant hand-off for invoice ${invoiceNumber}`
    : `Mark invoice ${invoiceNumber} as sent to the accountant`;

  return (
    <div>
      <button
        type="button"
        className={`btn small ${handedOver ? 'ghost' : ''}`}
        disabled={pending}
        aria-label={label}
        aria-busy={pending}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            try {
              const result = await setHandoffAction(invoiceNumber, !handedOver);
              if (!result.ok) setError(result.error);
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : 'Failed');
            }
          });
        }}
      >
        {pending ? 'Saving…' : handedOver ? 'Undo' : 'Mark sent to accountant'}
      </button>
      {error ? <span className="sub" role="alert">{error}</span> : null}
    </div>
  );
}
