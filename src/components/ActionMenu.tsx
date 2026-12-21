import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Check, Ellipsis } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { DayPopover } from './DayPopover';

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect?: () => void;
  /** Opens in a new tab instead of calling onSelect. */
  href?: string;
  /** Second line: what the action does, where the label alone doesn't say it. */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  /** A switch: shows a check mark while on. */
  checked?: boolean;
  /** Line above, starts a new group. */
  separator?: boolean;
}

const MENU_WIDTH = 256;

/**
 * „⋯“ button with a menu — the place for everything that is not the main action of a card, a dialog
 * or a page. `children` replaces the icon (e.g. the plan title). Falsy items are skipped, so callers
 * can write conditions inline.
 */
export function ActionMenu({ items, label = 'Weitere Aktionen', icon: Icon = Ellipsis, className = 'icon-btn', align = 'right', width = MENU_WIDTH, children }: {
  items: (MenuItem | false | null | undefined)[];
  label?: string;
  icon?: LucideIcon;
  className?: string;
  align?: 'left' | 'right';
  width?: number;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = items.filter((i): i is MenuItem => !!i);

  const entries = () => [...(listRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])];
  useEffect(() => {
    if (open) listRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [open]);

  if (shown.length === 0) return null;

  const close = () => { setOpen(false); buttonRef.current?.focus({ preventScroll: true }); };
  const onKeyDown = (e: KeyboardEvent) => {
    const list = entries();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
    if (e.key === 'Tab') setOpen(false);
    if (to === undefined || list.length === 0) return;
    e.preventDefault();
    list[(to + list.length) % list.length].focus();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={className}
        onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={children ? undefined : label}
        title={label}
      >
        {children ?? <Icon size={20} aria-hidden />}
      </button>
      {open && (
        <DayPopover anchorRef={buttonRef} onClose={close} label={label} align={align} width={width} role="menu"
          className="action-menu" estimatedHeight={shown.length * 46 + 24}>
          <div ref={listRef} onKeyDown={onKeyDown}>
            {shown.map(item => {
              const content = (
                <>
                  {item.icon && <item.icon size={18} aria-hidden />}
                  <span className="action-menu-text">
                    {item.label}
                    {item.hint && <small>{item.hint}</small>}
                  </span>
                  {item.checked && <Check size={18} className="action-menu-check" aria-hidden />}
                </>
              );
              const cls = `action-menu-item${item.danger ? ' is-danger' : ''}${item.separator ? ' has-separator' : ''}`;
              return item.href ? (
                <a key={item.label} role="menuitem" className={cls} href={item.href} target="_blank" rel="noopener noreferrer" onClick={close}>
                  {content}
                </a>
              ) : (
                <button key={item.label} type="button" className={cls} disabled={item.disabled}
                  role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked}
                  onClick={() => { close(); item.onSelect?.(); }}>
                  {content}
                </button>
              );
            })}
          </div>
        </DayPopover>
      )}
    </>
  );
}
