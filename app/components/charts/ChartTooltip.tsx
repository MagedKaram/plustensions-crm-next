'use client';

import { useEffect, useRef } from 'react';

type Parsed = { t: string; r: Array<[string, string, string]> };

function parse(raw: string | null): Parsed | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Parsed;
    return value && typeof value.t === 'string' && Array.isArray(value.r) ? value : null;
  } catch {
    return null;
  }
}

// Only CSS colour values we write ourselves (var(--series-1), #6f4596) may become a style.
const SAFE_COLOR = /^(var\(--[a-z0-9-]+\)|#[0-9a-f]{3,8})$/i;

/**
 * One tooltip for every chart on the page. Marks carry data-tip (see tipAttr in Charts.tsx); the
 * tooltip follows the pointer, and shows next to a focused mark for keyboard users. Text is set with
 * textContent only.
 */
export function ChartTooltip() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const tip = ref.current;
    if (!tip) return;
    let current: Element | null = null;

    const render = (data: Parsed) => {
      tip.replaceChildren();
      const title = document.createElement('div');
      title.className = 'tip-title';
      title.textContent = data.t;
      tip.appendChild(title);
      for (const [label, color, value] of data.r) {
        const row = document.createElement('div');
        row.className = 'tip-row';
        const key = document.createElement('span');
        key.className = 'tip-key';
        if (color && SAFE_COLOR.test(color)) {
          const swatch = document.createElement('i');
          swatch.style.background = color;
          key.appendChild(swatch);
        }
        key.appendChild(document.createTextNode(label));
        const val = document.createElement('span');
        val.className = 'tip-val';
        val.textContent = value;
        row.append(key, val);
        tip.appendChild(row);
      }
    };

    const place = (x: number, y: number) => {
      const { width, height } = tip.getBoundingClientRect();
      const left = Math.min(Math.max(8, x + 14), window.innerWidth - width - 8);
      const top = y - height - 12 < 8 ? y + 16 : y - height - 12;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    };

    const show = (el: Element) => {
      if (el === current) return true;
      const data = parse(el.getAttribute('data-tip'));
      if (!data) return false;
      current = el;
      render(data);
      tip.classList.add('is-on');
      return true;
    };
    const hide = () => {
      current = null;
      tip.classList.remove('is-on');
    };

    const onMove = (event: PointerEvent) => {
      const el = (event.target as Element | null)?.closest?.('[data-tip]');
      if (!el) {
        if (current) hide();
        return;
      }
      if (show(el)) place(event.clientX, event.clientY);
    };
    const onFocus = (event: FocusEvent) => {
      const el = (event.target as Element | null)?.closest?.('[data-tip]');
      if (!el || !show(el)) return;
      const box = el.getBoundingClientRect();
      place(box.left + box.width / 2, box.top);
    };
    const onBlur = () => hide();
    const onScroll = () => {
      if (current) hide();
    };
    // Esc hides the tooltip without moving focus (WCAG 1.4.13).
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && current) hide();
    };

    document.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  return <div className="chart-tip" ref={ref} role="tooltip" aria-hidden="true" />;
}
