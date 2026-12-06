'use client';

import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export type RowMenuItem = {
  key: string;
  label: string;
  /** Runs the action. Leave out when the item is a link (href). */
  onSelect?: () => void;
  /** Makes the item a real link (can be opened in a new tab) instead of a button. */
  href?: string;
  disabled?: boolean;
  /** Shown under the label (e.g. why it is disabled). */
  note?: string;
  danger?: boolean;
};

/**
 * A "More" button that opens a small menu of row actions. The menu is position: fixed next to the
 * button, so a scrolling table never clips it. Arrow keys move, Esc closes and returns focus, a click
 * outside closes. Disabled items stay listed with their reason.
 */
export function RowMenu({ label, items, disabled = false, icon }: { label: string; items: RowMenuItem[]; disabled?: boolean; icon?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = useCallback((focusButton: boolean) => {
    setOpen(false);
    // Forget the position, so the next open measures again and the focus effect below runs again.
    setPos(null);
    if (focusButton) buttonRef.current?.focus();
  }, []);

  const place = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const box = button.getBoundingClientRect();
    const width = 220;
    const height = menuRef.current?.offsetHeight ?? 160;
    const left = Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8));
    const below = box.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, box.top - height - 6) : below;
    setPos({ top, left });
  }, []);

  useEffect(() => {
    if (!open) return;
    place();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) close(false);
    };
    const onMove = () => close(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, place, close]);

  // Move focus into the menu once it is placed (a menu still hidden while unplaced cannot take focus).
  useEffect(() => {
    if (!open || !pos) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [open, pos]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const list = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const index = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      list[(index + 1) % list.length]?.focus({ preventScroll: true });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      list[(index - 1 + list.length) % list.length]?.focus({ preventScroll: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      list[0]?.focus({ preventScroll: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      list[list.length - 1]?.focus({ preventScroll: true });
    } else if (event.key === 'Tab') {
      close(false);
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="btn small ghost icon row-menu-btn"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          } else if (event.key === 'Escape' && open) {
            event.preventDefault();
            close(true);
          }
        }}
      >
        {icon ?? (
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
            <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
          </svg>
        )}
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          className="row-menu"
          role="menu"
          aria-label={label}
          style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden' }}
          onKeyDown={onKeyDown}
        >
          {items.map((item) =>
            item.href && !item.disabled ? (
              <Link
                key={item.key}
                href={item.href}
                role="menuitem"
                className={item.danger ? 'is-danger' : undefined}
                onClick={() => close(false)}
              >
                <span>{item.label}</span>
                {item.note ? <small>{item.note}</small> : null}
              </Link>
            ) : (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                className={item.danger ? 'is-danger' : undefined}
                // aria-disabled (not disabled) keeps the item focusable, so keyboard and screen reader users reach its reason.
                aria-disabled={item.disabled || undefined}
                aria-describedby={item.note ? `${menuId}-${item.key}-note` : undefined}
                onClick={() => {
                  if (item.disabled) return;
                  close(true);
                  item.onSelect?.();
                }}
              >
                <span>{item.label}</span>
                {item.note ? <small id={`${menuId}-${item.key}-note`} aria-hidden="true">{item.note}</small> : null}
              </button>
            ),
          )}
        </div>
      ) : null}
    </>
  );
}
