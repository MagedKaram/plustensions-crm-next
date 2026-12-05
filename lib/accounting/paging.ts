// Page / page size handling of the Goods and Expenses lists. Pure module.

export const PAGE_SIZES = [25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 50;

export type Paging = { page: number; pageSize: number };

/** ?page and ?pageSize from the URL: page >= 1 (default 1), pageSize 25/50/100 (default 50). */
export function parsePaging(page: unknown, pageSize: unknown): Paging {
  const p = Number(page);
  const size = Number(pageSize);
  return {
    page: Number.isSafeInteger(p) && p >= 1 ? p : 1,
    pageSize: (PAGE_SIZES as readonly number[]).includes(size) ? size : DEFAULT_PAGE_SIZE,
  };
}

/** Number of pages for `total` rows (at least 1). */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
}

/** The page clamped to 1..pageCount. */
export function clampPage(page: number, total: number, pageSize: number): number {
  return Math.min(Math.max(1, page), pageCount(total, pageSize));
}

/** LIMIT / OFFSET of a page. */
export function pageWindow({ page, pageSize }: Paging) {
  return { limit: pageSize, offset: (page - 1) * pageSize };
}

/**
 * Page numbers to show as links: first, last, and `around` pages each side of the current one,
 * with 'gap' where pages are left out. pageItems(6, 20) -> [1, 'gap', 4, 5, 6, 7, 8, 'gap', 20].
 */
export function pageItems(current: number, totalPages: number, around = 2): Array<number | 'gap'> {
  const pages = new Set<number>([1, totalPages]);
  for (let p = current - around; p <= current + around; p++) {
    if (p >= 1 && p <= totalPages) pages.add(p);
  }
  const sorted = [...pages].sort((a, b) => a - b);
  const items: Array<number | 'gap'> = [];
  let previous = 0;
  for (const p of sorted) {
    if (p - previous === 2) items.push(p - 1);
    else if (p - previous > 2) items.push('gap');
    items.push(p);
    previous = p;
  }
  return items;
}
