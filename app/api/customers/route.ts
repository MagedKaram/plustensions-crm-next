import { NextRequest, NextResponse } from 'next/server';
import { getCustomers } from '@/lib/customers';
import { publicErrorMessage, publicErrorStatus } from '@/lib/errors';

export async function GET(request: NextRequest) {
  try {
    void request;
    const rows = await getCustomers();

    return NextResponse.json({ customers: rows });
  } catch (error) {
    return NextResponse.json(
      { error: publicErrorMessage(error, 'Could not load customers', 'api/customers') },
      { status: publicErrorStatus(error) },
    );
  }
}
