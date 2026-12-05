import { RecordList, type RecordListSearchParams } from '../../components/accounting/RecordList';

import { deleteGoodsInvoiceAction } from './actions';

export const dynamic = 'force-dynamic';

export default async function TaxInvoicesPage({
  searchParams,
}: {
  searchParams: Promise<RecordListSearchParams>;
}) {
  return (
    <RecordList kind="goods" searchParams={await searchParams} deleteAction={deleteGoodsInvoiceAction} />
  );
}
