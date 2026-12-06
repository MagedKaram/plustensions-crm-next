import type { Metadata } from 'next';
import { RecordDetail } from '../../../components/accounting/RecordDetail';

import {
  clearTaxDuplicate,
  deleteTaxInvoiceAction,
  restoreTaxInvoice,
  saveTaxInvoice,
  voidTaxInvoice,
} from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Goods invoice' };

export default async function TaxInvoiceDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return (
    <RecordDetail
      kind="goods"
      id={id}
      actions={{
        save: saveTaxInvoice,
        clearDuplicate: clearTaxDuplicate,
        void: voidTaxInvoice,
        restore: restoreTaxInvoice,
        delete: deleteTaxInvoiceAction,
      }}
    />
  );
}
