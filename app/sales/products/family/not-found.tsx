import type { Metadata } from 'next';
import Link from 'next/link';
import { Shell } from '../../../components/Shell';

export const metadata: Metadata = { title: 'Product family not found' };

/** A family name that is not valid or was never sold: a 404 inside the app frame. */
export default function FamilyNotFound() {
  return (
    <Shell title="Product family" trail={[{ href: '/sales/products', label: 'Sales products' }]}>
      <div className="empty">
        <strong>Product family not found</strong>
        No product family with this name was ever sold. The name may have changed.
        <div className="btn-row"><Link className="btn ghost small" href="/sales/products">All product families</Link></div>
      </div>
    </Shell>
  );
}
