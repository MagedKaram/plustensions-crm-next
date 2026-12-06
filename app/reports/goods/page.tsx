import type { Metadata } from 'next';

import { AccountingReportPage } from '../../components/AccountingReportPage';

export const metadata: Metadata = { title: 'Goods report' };

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function GoodsReportsPage({ searchParams }: Props) {
  const params = await searchParams;

  return <AccountingReportPage kind="goods" searchParams={params} />;
}
