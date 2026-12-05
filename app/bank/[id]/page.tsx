import { RecordDetail } from '../../components/accounting/RecordDetail';

import {
  clearBankDuplicate,
  deleteBankInvoiceAction,
  restoreBankInvoice,
  saveBankInvoice,
  voidBankInvoice,
} from './actions';

export const dynamic = 'force-dynamic';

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
