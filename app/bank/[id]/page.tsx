import type { Metadata } from 'next';
import { RecordDetail } from '../../components/accounting/RecordDetail';

import {
  clearBankDuplicate,
  deleteBankInvoiceAction,
  restoreBankInvoice,
  saveBankInvoice,
  voidBankInvoice,
} from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Expense' };

export default async function BankInvoiceDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return (
    <RecordDetail
      kind="expenses"
      id={id}
      actions={{
        save: saveBankInvoice,
        clearDuplicate: clearBankDuplicate,
        void: voidBankInvoice,
        restore: restoreBankInvoice,
        delete: deleteBankInvoiceAction,
      }}
    />
  );
}
