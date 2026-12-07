// Chart components (server-rendered HTML/CSS marks, no chart library). Every mark that has a value
// carries a data-tip for the one page-wide <ChartTooltip />, is keyboard focusable, and every chart
// can render a table view, so a value is never only in a tooltip. Colours come from CSS variables
// (--series-*, --ramp-*, status tokens) defined and validated in app/globals.css.

import type { CSSProperties, ReactNode } from 'react';
import { compactNumber, niceTicks, pct } from './scale';

export type TipRow = { label: string; color?: string; value: string };
export type Tip = { title: string; rows: TipRow[] };

/** Serialised tooltip for data-tip (read with textContent by ChartTooltip, never as HTML). */
export function tipAttr(tip: Tip): string {
  return JSON.stringify({ t: tip.title, r: tip.rows.map((r) => [r.label, r.color || '', r.value]) });
}

export type Series = { key: string; label: string; color: string };

export function Legend({ series, line = false }: { series: Series[]; line?: boolean }) {
  return (
    <div className="chart-legend" aria-hidden="true">
      {series.map((s) => (
        <span key={s.key}><i className={line ? 'line' : undefined} style={{ background: s.color }} />{s.label}</span>
      ))}
    </div>
  );
}

/** axisLabel: text under the column (default label; '' leaves it blank when many columns would crowd the axis). */
export type ColumnCategory = { key: string; label: string; current?: boolean; axisLabel?: string };

/**
 * Columns, stacked (default) or grouped side by side. values[category][series] = number.
 * One axis, ticks rounded; caps show the column total when `caps` is set (stacked only).
 */
export function ColumnChart({
  categories,
  series,
  values,
  format,
  label,
  stacked = true,
  caps = false,
  height = 200,
  legend = true,
}: {
  categories: ColumnCategory[];
  series: Series[];
  values: Record<string, Record<string, number>>;
  format: (value: number) => string;
  /** Accessible name of the chart, e.g. "Invoiced per month, EUR". */
  label: string;
  stacked?: boolean;
  caps?: boolean;
  height?: number;
  legend?: boolean;
}) {
  const get = (c: string, s: string) => Math.max(0, Number(values[c]?.[s] || 0));
  const totals = categories.map((c) => series.reduce((sum, s) => sum + get(c.key, s.key), 0));
  const peak = stacked ? Math.max(0, ...totals) : Math.max(0, ...categories.flatMap((c) => series.map((s) => get(c.key, s.key))));
  const ticks = niceTicks(peak, 4);
  const top = ticks[ticks.length - 1] || 1;
  // Keep room above the tallest column for its cap label.
  const plotStyle = { '--plot-h': `${height}px` } as CSSProperties;

  return (
    <figure className="chart" style={{ margin: 0 }}>
      {legend && series.length > 1 ? <Legend series={series} /> : null}
      <div className="cols" style={plotStyle}>
        <div className="cols-axis" aria-hidden="true">
          {ticks.map((t) => <span key={t} style={{ bottom: `${pct(t, top)}%` }}>{compactNumber(t, top)}</span>)}
        </div>
        <div className="cols-plot" role="list" aria-label={label}>
          {ticks.slice(1).map((t) => <span className="cols-grid" key={t} style={{ bottom: `${pct(t, top)}%` }} aria-hidden="true" />)}
          {categories.map((c, i) => {
            const total = totals[i];
            const tip: Tip = {
              title: c.label,
              rows: [
                ...series.map((s) => ({ label: s.label, color: s.color, value: format(get(c.key, s.key)) })),
                ...(stacked && series.length > 1 ? [{ label: 'Total', value: format(total) }] : []),
              ],
            };
            const aria = `${c.label}: ${tip.rows.map((r) => `${r.label} ${r.value}`).join(', ')}`;
            return (
              <div className="col" key={c.key} role="listitem" tabIndex={0} data-tip={tipAttr(tip)} aria-label={aria}>
                <span className="col-hit" aria-hidden="true" />
                {stacked ? (
                  <>
                    {caps && total > 0 ? <span className="col-cap" aria-hidden="true">{compactNumber(total, top)}</span> : null}
                    <span className="col-stack" style={{ height: `${pct(total, top)}%` }} aria-hidden="true">
                      {series.map((s) => {
                        const v = get(c.key, s.key);
                        if (!v) return null;
                        return <span className="seg" key={s.key} style={{ height: `${pct(v, total)}%`, background: s.color, flex: 'none' }} />;
                      })}
                    </span>
                  </>
                ) : (
                  <span className="col-group" aria-hidden="true">
                    {series.map((s) => (
                      <span className="col-stack" key={s.key}>
                        <span className="seg" style={{ height: `${pct(get(c.key, s.key), top)}%`, background: s.color, marginTop: 'auto' }} />
                      </span>
                    ))}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <div className="cols-x" aria-hidden="true">
          {categories.map((c) => <span key={c.key} className={c.current ? 'is-current' : undefined}>{c.axisLabel ?? c.label}</span>)}
        </div>
      </div>
    </figure>
  );
}

export type BarPart = { key: string; label: string; value: number; color: string };
export type BarItem = { key: string; label: string; href?: string; parts: BarPart[]; value: string; note?: string };

/** Ranked horizontal bars, one row per item; parts stack inside a row (2px gaps). */
export function BarList({ items, format, label }: { items: BarItem[]; format: (value: number) => string; label: string }) {
  const max = Math.max(0, ...items.map((item) => item.parts.reduce((sum, p) => sum + Math.max(0, p.value), 0)));
  return (
    <ol className="barlist" aria-label={label}>
      {items.map((item) => {
        const total = item.parts.reduce((sum, p) => sum + Math.max(0, p.value), 0);
        const tip: Tip = {
          title: item.label,
          rows: [...item.parts.map((p) => ({ label: p.label, color: p.color, value: format(p.value) })), ...(item.parts.length > 1 ? [{ label: 'Total', value: format(total) }] : [])],
        };
        return (
          <li key={item.key}>
            <span className="bl-label">{item.href ? <a href={item.href}>{item.label}</a> : item.label}</span>
            <span className="bl-value">{item.value}{item.note ? <small>{item.note}</small> : null}</span>
            <span className="bl-track" role="img" tabIndex={0} data-tip={tipAttr(tip)} aria-label={`${item.label}: ${tip.rows.map((r) => `${r.label} ${r.value}`).join(', ')}`}>
              {item.parts.filter((p) => p.value > 0).map((p) => (
                <span className="seg" key={p.key} style={{ width: `${pct(p.value, max)}%`, background: p.color }} />
              ))}
              <span className="bl-rest" />
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export type SegPart = { key: string; label: string; value: number; color: string; display: string; darkText?: boolean };

/**
 * One whole split into parts (tall 28px or thin 8px). Tall parts print their share inside when it
 * fits (about 9% of the width and up); the legend below lists every part with its value.
 */
export function SegmentedBar({ parts, label, thin = false, legend = true }: { parts: SegPart[]; label: string; thin?: boolean; legend?: boolean }) {
  const total = parts.reduce((sum, p) => sum + Math.max(0, p.value), 0);
  return (
    <div>
      <div className={`seg-bar${thin ? ' thin' : ''}`} role="list" aria-label={label}>
        {parts.filter((p) => p.value > 0).map((p) => {
          const share = pct(p.value, total);
          return (
            <span
              key={p.key}
              role="listitem"
              className={p.darkText ? 'dark-text' : undefined}
              style={{ width: `${share}%`, background: p.color }}
              tabIndex={0}
              data-tip={tipAttr({ title: p.label, rows: [{ label: 'Amount', color: p.color, value: p.display }, { label: 'Share', value: `${Math.round(share)}%` }] })}
              aria-label={`${p.label}: ${p.display}, ${Math.round(share)}%`}
            >
              {!thin && share >= 9 ? <em aria-hidden="true">{Math.round(share)}%</em> : null}
            </span>
          );
        })}
      </div>
      {legend ? (
        <div className="seg-legend" aria-hidden="true">
          {parts.map((p) => <span key={p.key}><i style={{ background: p.color }} />{p.label} <b>{p.display}</b></span>)}
        </div>
      ) : null}
    </div>
  );
}

/** Progress of value toward max. tone: accent (default), good (green) or bad (red). */
export function Meter({ value, max, tone, label, left, right }: { value: number; max: number; tone?: 'good' | 'bad'; label: string; left?: ReactNode; right?: ReactNode }) {
  const share = pct(value, max);
  return (
    <div>
      <div className={`meter${tone ? ` ${tone}` : ''}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)}>
        <span style={{ width: `${share}%` }} />
      </div>
      {left || right ? <div className="meter-row"><span>{left}</span><span>{right}</span></div> : null}
    </div>
  );
}

/** Small trend line; the last point is marked. Decorative (the numbers are on the card). */
export function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 0);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * 100, 32 - ((v - min) / span) * 28]);
  const line = pts.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
  const [lx, ly] = pts[pts.length - 1];
  return (
    <div style={{ position: 'relative' }} aria-hidden="true">
      <svg className="spark" viewBox="0 0 100 36" preserveAspectRatio="none">
        <polygon className="spark-area" points={`0,36 ${line} 100,36`} />
        <polyline className="spark-line" points={line} />
      </svg>
      <span
        style={{
          position: 'absolute', left: `${lx}%`, top: `${(ly / 36) * 100}%`, width: 9, height: 9, borderRadius: '50%',
          transform: 'translate(-50%, -50%)', background: 'var(--accent)', boxShadow: '0 0 0 2px var(--surface)',
        }}
        className="spark-end"
      />
    </div>
  );
}

/** The table twin of a chart, collapsed under "Show as table". */
export function ChartTable({ summary = 'Show as table', children }: { summary?: string; children: ReactNode }) {
  return (
    <details className="chart-table">
      <summary>{summary}</summary>
      <div className="table-wrap">{children}</div>
    </details>
  );
}
