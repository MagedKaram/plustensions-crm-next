// URL state of the Goods / Expenses lists (filters, toggles, page) and links that keep it.
// Pure module, unit-tested in tests/accounting-list-params.test.ts.

import { parseIncludeMode, type IncludeMode } from './bookable';
import { isFlagOn } from './export';
import { isRecordStatus, parseIsoDate } from './fields';
import { DEFAULT_PAGE_SIZE, parsePaging } from './paging';
import type { RecordFilters } from './sql';

export type ListSearchParams = Record<string, string | string[] | undefined>;

export type ListState = {
  q: string;
  status: string;
  from: string;
  to: string;
  /** Only records without an invoice date. */
  undated: boolean;
  /** Also show voided records. */
  voided: boolean;
  /** Totals line and export links: bookable only, or everything that is not voided. */
  include: IncludeMode;
  page: number;
  pageSize: number;
  /** Filter values that were ignored because they are invalid (for a notice). */
  ignored: string[];
};

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value ?? '').trim();
}

/** Reads and validates the list state; invalid filter values are dropped and named in `ignored`. */
export function readListState(params: ListSearchParams): ListState {
  const ignored: string[] = [];

  const q = first(params.q).slice(0, 200);

  let status = first(params.status);
  if (status && !isRecordStatus(status)) {
    ignored.push('status');
    status = '';
  }

  const date = (name: 'from' | 'to') => {
    const raw = first(params[name]);
    if (!raw) return '';
    const iso = parseIsoDate(raw);
    if (!iso) ignored.push(name === 'from' ? 'From date' : 'To date');
    return iso ?? '';
  };

  const from = date('from');
  const to = date('to');
  const { page, pageSize } = parsePaging(first(params.page) || undefined, first(params.pageSize) || undefined);

  return {
    q,
    status,
    from,
    to,
    undated: isFlagOn(first(params.undated)),
    voided: isFlagOn(first(params.voided)),
    include: parseIncludeMode(first(params.include)),
    page,
    pageSize,
    ignored,
  };
}

/** The record filters of a list state (the list itself shows every non-voided record). */
export function listFilters(state: ListState): RecordFilters {
  return {
    q: state.q,
    status: state.status,
    from: state.from,
    to: state.to,
    undated: state.undated,
    voided: state.voided,
  };
}

/** Link to `path` with the state (defaults left out) and `overrides` applied. */
export function listHref(path: string, state: Partial<ListState>, overrides: Partial<ListState> = {}): string {
  const s = { ...state, ...overrides };
  const params = new URLSearchParams();
  if (s.q) params.set('q', s.q);
  if (s.status) params.set('status', s.status);
  if (s.from) params.set('from', s.from);
  if (s.to) params.set('to', s.to);
  if (s.undated) params.set('undated', '1');
  if (s.voided) params.set('voided', '1');
  if (s.include === 'all') params.set('include', 'all');
  if (s.pageSize && s.pageSize !== DEFAULT_PAGE_SIZE) params.set('pageSize', String(s.pageSize));
  if (s.page && s.page > 1) params.set('page', String(s.page));
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
