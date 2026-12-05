// Expense invoice records as CSV. Shared implementation: lib/accounting/export-route.ts
// (filters q, status, from, to, undated, include, voided; ?iban=full needs accounting.export_full_iban).

import type { NextRequest } from 'next/server';

import { handleAccountingExport } from '@/lib/accounting/export-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  return handleAccountingExport('expenses', request);
}
