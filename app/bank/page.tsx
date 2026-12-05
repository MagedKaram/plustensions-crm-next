import { RecordList, type RecordListSearchParams } from '../components/accounting/RecordList';

import { deleteExpenseInvoiceAction } from './actions';

export const dynamic = 'force-dynamic';

export default async function BankInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<RecordListSearchParams>;
}) {
  return (
    <RecordList kind="expenses" searchParams={await searchParams} deleteAction={deleteExpenseInvoiceAction} />
  );
}
