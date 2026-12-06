// Small server components shared by the money-in pages (invoice detail, customers, needs a call).
// Money is always kept per currency: one line per currency, never a sum across currencies.

import type { ReactNode } from 'react';
import { money } from '@/lib/format';
import { BigMoney } from '../invoices/Dashboard';

export type Amounts = Array<{ currency: string; amount: number }>;

/** "Not known" in muted text, for values that were never recorded. */
export function NotKnown({ text = 'Not known' }: { text?: string }) {
  return <span className="muted mi-unknown">{text}</span>;
}

/** One line per currency. `empty` is shown when there is nothing. */
export function MoneyLines({ amounts, empty = '—', className }: { amounts: Amounts; empty?: ReactNode; className?: string }) {
  const rows = amounts.filter((a) => a.amount);
  if (!rows.length) return <span className="muted">{empty}</span>;
  return (
    <span className={`mi-lines${className ? ` ${className}` : ''}`}>
      {rows.map((a) => <span key={a.currency} className="money">{money(a.amount, a.currency)}</span>)}
    </span>
  );
}

/** The currency with the most money (EUR on a tie or when empty). */
export function leadingCurrency(...lists: Amounts[]): string {
  let best = { currency: 'EUR', amount: -1 };
  for (const list of lists) {
    for (const a of list) if (a.amount > best.amount) best = a;
    if (best.amount > 0) return best.currency;
  }
  return best.currency;
}

/**
 * Stat card with an icon, a label and a big amount in one currency. Other currencies are named on
 * their own lines under the number, never added in.
 */
export function AmountCard({
  label,
  icon,
  tone,
  amounts,
  currency,
  hint,
  foot,
}: {
  label: string;
  icon: ReactNode;
  tone?: 'primary' | 'success' | 'warn' | 'danger';
  amounts: Amounts;
  currency: string;
  hint?: ReactNode;
  foot?: ReactNode;
}) {
  const main = amounts.find((a) => a.currency === currency)?.amount ?? 0;
  const rest = amounts.filter((a) => a.currency !== currency && a.amount);
  return (
    <div className={`kpi${tone ? ` is-${tone}` : ''}`}>
      <div className="kpi-top">
        <span className="kpi-icon" aria-hidden="true">{icon}</span>
        <span className="kpi-label">{label}</span>
      </div>
      <div className="kpi-value"><BigMoney amount={main} currency={currency} /></div>
      {hint || rest.length ? (
        <div className="kpi-hint">
          {hint}
          {rest.map((a) => <span key={a.currency} className="sub">Also {money(a.amount, a.currency)}</span>)}
        </div>
      ) : null}
      {foot ? <div className="kpi-foot">{foot}</div> : null}
    </div>
  );
}

/** Stat card with a plain count. */
export function CountCard({ label, icon, tone, value, hint, foot }: { label: string; icon: ReactNode; tone?: 'primary' | 'success' | 'warn' | 'danger'; value: ReactNode; hint?: ReactNode; foot?: ReactNode }) {
  return (
    <div className={`kpi${tone ? ` is-${tone}` : ''}`}>
      <div className="kpi-top">
        <span className="kpi-icon" aria-hidden="true">{icon}</span>
        <span className="kpi-label">{label}</span>
      </div>
      <div className="kpi-value">{value}</div>
      {hint ? <div className="kpi-hint">{hint}</div> : null}
      {foot ? <div className="kpi-foot">{foot}</div> : null}
    </div>
  );
}

export const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;

/** tel: link for a phone number as typed (spaces and dashes are dropped in the link only). */
export function telHref(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, '');
  return digits.replace(/\+/g, '').length >= 6 ? `tel:${digits}` : null;
}

export function PhoneLink({ phone, className }: { phone: string | null | undefined; className?: string }) {
  const text = String(phone ?? '').trim();
  if (!text) return null;
  const href = telHref(text);
  return href ? <a className={className} href={href}>{text}</a> : <span className={className}>{text}</span>;
}

export function EmailLink({ email, className }: { email: string | null | undefined; className?: string }) {
  const text = String(email ?? '').trim();
  if (!text) return null;
  return <a className={className} href={`mailto:${text}`} title={text}>{text}</a>;
}

/** Drive folder link of a customer, when the id looks like one. */
export function driveFolderHref(folderId: string | null | undefined): string | null {
  const id = String(folderId ?? '').trim();
  return id ? `https://drive.google.com/drive/folders/${encodeURIComponent(id)}` : null;
}
