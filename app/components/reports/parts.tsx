// Small shared pieces of the report pages (P&L, goods and expenses reports). Server components.

import { Fragment, type ReactNode } from 'react';

import { reportMoney } from '@/lib/btw';

/**
 * Big card number for a report amount: the currency group small in front, the amount on one line.
 * `signed` prints a clear + or − in front (used for profit / loss).
 */
export function ReportBigMoney({ amount, currency, signed = false }: { amount: number; currency: string; signed?: boolean }) {
  const text = reportMoney(Math.abs(amount), currency);
  const space = text.indexOf(' ');
  const sign = amount < 0 ? '−' : signed && amount > 0 ? '+' : '';
  return (
    <span className="big-money">
      <span className="cur">{text.slice(0, space)}</span>
      {sign}
      {text.slice(space + 1)}
    </span>
  );
}

/** Report amount with a real minus sign for negative values ('EUR −1.234,00'). */
export function signedMoney(amount: number, currency: string): string {
  if (amount >= 0) return reportMoney(amount, currency);
  const text = reportMoney(Math.abs(amount), currency);
  const space = text.indexOf(' ');
  return `${text.slice(0, space)} −${text.slice(space + 1)}`;
}

/** Panel shown when the report data could not be loaded. */
export function ReportLoadError({ title, message }: { title: string; message: string | null }) {
  return (
    <div className="panel error-panel" role="alert">
      <div className="panel-head">
        <h2>{title}</h2>
      </div>
      <div className="msg">{message || 'Unknown error.'}</div>
    </div>
  );
}

/** Two panels side by side (3:2) when both are there, one full-width panel otherwise. */
export function PanelRow({ children }: { children: ReactNode[] }) {
  const items = children.filter(Boolean);
  if (!items.length) return null;
  if (items.length === 1) return <>{items[0]}</>;
  return <div className="grid-3-2">{items.map((item, i) => <Fragment key={i}>{item}</Fragment>)}</div>;
}

export const plural = (count: number, word: string, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
