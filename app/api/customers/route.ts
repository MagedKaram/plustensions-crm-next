import { NextRequest, NextResponse } from 'next/server';
import { getCustomers } from '@/lib/customers';

export async function GET(request: NextRequest) {
  try {
    void request;
    const rows = await getCustomers();

    return NextResponse.json({ customers: rows });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
