import type { Metadata } from 'next';
import { EntryCard } from '../components/admin/EntryCard';
import { safeNextPath } from '@/lib/session';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sign in' };

type SearchParams = Promise<{ next?: string }>;

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  return (
    <EntryCard>
      <h1>Sign in</h1>
      <p className="login-copy">Customer invoices, goods, expenses and reports for Plus Tensions.</p>
      <LoginForm nextPath={safeNextPath(params.next)} />
    </EntryCard>
  );
}
