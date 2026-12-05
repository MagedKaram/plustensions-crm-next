'use client';

import { useState, useTransition } from 'react';
import { setHandoffAction } from './actions';

export function HandoffButton({ invoiceNumber, handedOver }: { invoiceNumber: string; handedOver: boolean }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div>
      <button
        className={`btn small ${handedOver ? 'ghost' : ''}`}
        disabled={pending}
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
      {error ? <span className="sub">{error}</span> : null}
    </div>
  );
}
