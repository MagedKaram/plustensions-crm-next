// "What they buy" and "Stopped buying" on a CRM customer page. Rendered only when the customer has
// counted sales invoices; the page loads the data and leaves this out on any error.

import Link from 'next/link';
import { shortDate } from '@/lib/format';
import type { FamilyStat, ProductStat, SalesCustomerProducts } from '@/lib/sales';
import { plural } from '../money-in/MoneyIn';
import { ReorderBadge, daysAgo, familyHref, gapText, salesMoney } from './SalesParts';

const MAX_VARIANTS = 6;

function variantsOf(family: string, products: ProductStat[]): { shown: string[]; more: number } {
  const names = [...new Set(products.filter((p) => p.family === family && p.timesBought > 0).map((p) => p.variant || p.name).filter((name) => name !== family))];
  return { shown: names.slice(0, MAX_VARIANTS), more: Math.max(0, names.length - MAX_VARIANTS) };
}

function StoppedPanel({ families }: { families: FamilyStat[] }) {
  return (
    <section className="panel sl-stopped" aria-labelledby="customer-stopped-title">
      <div className="panel-head">
        <div>
          <h2 id="customer-stopped-title">Stopped buying</h2>
          <p>
            Bought regularly, then left out of several orders in a row (unlikely by chance), while they still order other
            things.
          </p>
        </div>
      </div>
      <ul className="sl-list">
        {families.map((f) => (
          <li key={f.family}>
            <span className="sl-list-main">
              <Link className="strong" href={familyHref(f.family)}>{f.family}</Link>
              <span className="sub">On {f.orderDays} of {plural(f.habitOrders, 'order')}, not on the last {f.missedOrders}; {salesMoney(f.revenue)} in all</span>
            </span>
            <span className="sl-list-side">
              <span>{f.lastBought ? `Last ${shortDate(f.lastBought)}` : 'Not bought'}</span>
              {f.daysSinceLast !== null ? <span className="sub">{daysAgo(f.daysSinceLast)}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WhatTheyBuy({ data }: { data: SalesCustomerProducts }) {
  const { customer, families, products, stoppedFamilies } = data;
  const bought = families.filter((f) => f.timesBought > 0 || f.revenue !== 0);
  if (!bought.length) return null;
  const listHref = `/sales/customers?q=${encodeURIComponent(customer.code || customer.name)}`;

  const table = (
    <section className="panel flush" aria-labelledby="customer-buys-title">
      <div className="panel-head mi-list-head">
        <div>
          <h2 id="customer-buys-title">What they buy</h2>
          <p className="sl-buy-meta">
            <ReorderBadge status={customer.status} />
            <span>Last order {shortDate(customer.lastOrder)}</span>
            <span>{gapText(customer.usualGapDays)}</span>
          </p>
        </div>
        <Link className="btn quiet small" href={listHref}>Sales customers</Link>
      </div>
      <div className="table-wrap cards mi-flush-table sl-buy-list">
        <table>
          <caption className="visually-hidden">Product families bought by {customer.name}, all time</caption>
          <thead>
            <tr>
              <th scope="col">Family</th>
              <th scope="col" className="num">Times bought</th>
              <th scope="col">Last bought</th>
              <th scope="col" className="num">Revenue</th>
            </tr>
          </thead>
          <tbody>
            {bought.map((f) => {
              const { shown, more } = variantsOf(f.family, products);
              return (
                <tr key={f.family}>
                  <th scope="row" data-label="Family" className="c-fam">
                    <Link className="main-cell" href={familyHref(f.family)}>{f.family}</Link>
                    {shown.length ? (
                      <span className="sub sl-variants">{shown.join(', ')}{more ? `, +${more} more` : ''}</span>
                    ) : null}
                  </th>
                  <td data-label="Times bought" className="num">{f.timesBought}</td>
                  <td data-label="Last bought" className="nowrap">
                    {f.lastBought ? shortDate(f.lastBought) : <span className="muted">Only returns</span>}
                    {f.stopped ? <span className="sub"><span className="badge sl-status is-lapsed">Stopped</span></span> : f.daysSinceLast !== null ? <span className="sub">{daysAgo(f.daysSinceLast)}</span> : null}
                  </td>
                  <td data-label="Revenue" className="num money">{salesMoney(f.revenue)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="result-meta mi-inset">All time, product lines only (no shipping), EUR excl. VAT.</p>
    </section>
  );

  if (!stoppedFamilies.length) return table;
  return (
    <div className="grid-3-2 sl-buys">
      {table}
      <StoppedPanel families={stoppedFamilies} />
    </div>
  );
}
