import { useEffect, useLayoutEffect, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { ModalPortal } from './Modal';

const POPOVER_WIDTH = 290;

/**
 * Small popover anchored to a button (☕ and 🏃 of a day, the ⋯ menus, the score of a recipe):
 * rendered into <body> so table cells and cards don't clip it, placed below the anchor — or above
 * when there is not enough room below — and kept inside the viewport. Closes on outside click and
 * Escape; without `backdrop` the page behind stays clickable and the owner closes it on a click
 * elsewhere.
 */
export function DayPopover({ anchorRef, onClose, label, estimatedHeight = 260, align = 'left', width: wanted = POPOVER_WIDTH, className = '', role = 'dialog', backdrop = true, preferAbove = false, children }: {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  label: string;
  /** Room the content needs below the anchor before it opens upwards instead. */
  estimatedHeight?: number;
  /** Edge of the anchor the popover lines up with. */
  align?: 'left' | 'right';
  width?: number;
  className?: string;
  role?: 'dialog' | 'menu';
  backdrop?: boolean;
  /** Opens upwards wherever there is room: what follows the anchor stays readable. */
  preferAbove?: boolean;
  children: ReactNode;
}) {
  const [pos, setPos] = useState<CSSProperties>({});

  useLayoutEffect(() => {
    const place = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const r = anchor.getBoundingClientRect();
      const width = Math.min(wanted, window.innerWidth - 16);
      const left = Math.max(8, Math.min(align === 'right' ? r.right - width : r.left, window.innerWidth - width - 8));
      const below = r.top < estimatedHeight
        || (!preferAbove && window.innerHeight - r.bottom > estimatedHeight);
      setPos(below
        ? { top: r.bottom + 4, left, width }
        : { bottom: window.innerHeight - r.top + 4, left, width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef, estimatedHeight, align, wanted, preferAbove]);

  useEffect(() => {
    // Capture: Escape closes the popover only, not the dialog it was opened from.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <ModalPortal>
      {backdrop && <div className="coffee-popover-backdrop" onClick={e => { e.stopPropagation(); onClose(); }} />}
      <div className={`coffee-popover ${className}`} style={pos} role={role} aria-label={label} onClick={e => e.stopPropagation()}>
        {children}
      </div>
    </ModalPortal>
  );
}
