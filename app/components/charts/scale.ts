// Pure helpers for the chart components: nice axis ticks and compact tick labels. Safe on server and client.

/** A "nice" step (1, 2, 2.5 or 5 times a power of ten) at or above `raw`. */
export function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const fraction = raw / power;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return nice * power;
}

/** Ticks from 0 to a rounded maximum at or above `max`, about `count` steps. */
export function niceTicks(max: number, count = 4): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0, 1];
  const step = niceStep(max / count);
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 1000; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

const grouped = new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 0 });

/**
 * Axis label: in full under 10,000 (8.500), compact above (12K, 1,2M, 0,25M). Dutch separators.
 * `scale` (the chart's top tick) picks the unit once per chart, so a column of 2.500 in a chart that
 * goes to 15K reads 2,5K. A value far below the unit is never rounded to 0: it drops to the next
 * smaller unit (30K in a 1M chart, 480 in a 40K chart).
 */
export function compactNumber(value: number, scale = value): string {
  const abs = Math.abs(value);
  if (abs === 0 || !Number.isFinite(abs)) return '0';
  const ref = Math.max(abs, Math.abs(scale));
  const sign = value < 0 ? '-' : '';
  const inUnit = (unit: number, suffix: string) => {
    const x = abs / unit;
    const digits = x >= 10 ? 0 : x >= 1 ? 1 : 2;
    return `${sign}${new Intl.NumberFormat('nl-NL', { maximumFractionDigits: digits }).format(x)}${suffix}`;
  };
  if (ref >= 1_000_000 && abs >= 100_000) return inUnit(1_000_000, 'M');
  if (ref >= 10_000 && abs >= 1000) return inUnit(1000, 'K');
  return `${sign}${grouped.format(abs)}`;
}

/** Percentage 0-100 of value within max (0 when max is 0). */
export function pct(value: number, max: number): number {
  if (!max || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, (value / max) * 100));
}
