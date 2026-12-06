import type { Metadata } from 'next';

import { AccountingReportPage } from '../../components/AccountingReportPage';

export const metadata: Metadata = { title: 'Expenses report' };

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function ExpenseReportsPage({ searchParams }: Props) {
  const params = await searchParams;

  return <AccountingReportPage kind="expenses" searchParams={params} />;
}
