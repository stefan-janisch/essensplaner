import { useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { MACRO_COLORS } from '../utils/nutritionColors';

/** Building blocks of the settings and the calculator (styles/settings.css). */

export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="set-group">
      {title && <h3>{title}</h3>}
      <div className="set-card">{children}</div>
    </section>
  );
}

/** Icon, name with one line of explanation, and the control on the right (or the whole row is a button). */
export function SettingRow({ icon: Icon, label, detail, children, onClick, link }: {
  icon: LucideIcon;
  label: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
  onClick?: () => void;
  /** Shows the arrow: the row leads to another page. */
  link?: boolean;
}) {
  const content = (
    <>
      <Icon size={20} aria-hidden />
      <span className="set-text"><strong>{label}</strong>{detail && <small>{detail}</small>}</span>
      {link && <ChevronRight size={18} className="set-chevron" aria-hidden />}
    </>
  );
  return onClick
    ? <button type="button" className="set-row" onClick={onClick}>{content}</button>
    : <div className="set-row">{content}{children}</div>;
}

/** Row that opens in place; `detail` says what is set, so it rarely has to be opened. */
export function SettingFold({ icon: Icon, label, detail, open, onToggle, children }: {
  icon: LucideIcon;
  label: string;
  detail?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="set-fold">
      <button type="button" className="set-row" aria-expanded={open} onClick={onToggle}>
        <Icon size={20} aria-hidden />
        <span className="set-text"><strong>{label}</strong>{detail && <small>{detail}</small>}</span>
        <ChevronDown size={18} className="set-chevron" aria-hidden />
      </button>
      {open && <div className="set-body">{children}</div>}
    </div>
  );
}

export function SwitchLine({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="set-switch-line">
      <span>{label}</span>
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={e => onChange(e.target.checked)} />
    </label>
  );
}

/** One of a few values, side by side over the full width. */
export function Choice<T extends string | number>({ label, hideLabel, value, options, onChange }: {
  label: string;
  hideLabel?: boolean;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="set-field">
      {!hideLabel && <span>{label}</span>}
      <div className="choice" role="group" aria-label={label}>
        {options.map(o => (
          <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

const show = (n: number | undefined) => n === undefined ? '' : n.toLocaleString('de-DE', { maximumFractionDigits: 1, useGrouping: false });

/**
 * Number with its unit. Only values between `min` and `max` are passed on; half-typed ones („1“ on
 * the way to „180“) wait, and leaving the field puts the last valid value back.
 */
export function NumberField({ label, unit, value, min, max, onChange, onClear, commitOnBlur }: {
  label: string;
  unit: string;
  value: number | undefined;
  min: number;
  max: number;
  onChange: (value: number) => void;
  /** Makes the field optional. */
  onClear?: () => void;
  /** Pass the value on when the field is left instead of while typing (each change is a request). */
  commitOnBlur?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const pass = (text: string) => {
    const n = parseFloat(text.replace(',', '.'));
    if (!text.trim()) onClear?.();
    else if (n >= min && n <= max && n !== value) onChange(n);
  };
  const commit = () => {
    if (commitOnBlur && draft !== null) pass(draft);
    setDraft(null);
  };
  return (
    <label className="set-field">
      <span>{label}</span>
      <span className="set-number">
        <input className="input" type="text" inputMode="decimal" value={draft ?? show(value)} placeholder={onClear ? 'optional' : undefined}
          onFocus={e => e.target.select()}
          onChange={e => { setDraft(e.target.value); if (!commitOnBlur) pass(e.target.value); }}
          onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        <em>{unit}</em>
      </span>
    </label>
  );
}

/** Share of the calories per macro as one bar, the grams below. */
export function MacroBar({ protein, carbs, fat }: { protein: number; carbs: number; fat: number }) {
  const parts = [
    { label: 'Protein', grams: protein, kcal: protein * 4, color: MACRO_COLORS.protein },
    { label: 'Kohlenhydrate', grams: carbs, kcal: carbs * 4, color: MACRO_COLORS.carbs },
    { label: 'Fett', grams: fat, kcal: fat * 9, color: MACRO_COLORS.fat },
  ];
  const total = parts.reduce((sum, p) => sum + p.kcal, 0) || 1;
  return (
    <span className="macro-bar">
      <span className="macro-bar-track" aria-hidden>{parts.map(p => <i key={p.label} style={{ width: `${(p.kcal / total) * 100}%`, background: p.color }} />)}</span>
      <span className="macro-bar-values">{parts.map(p => <span key={p.label}><b>{Math.round(p.grams)} g</b>{p.label}</span>)}</span>
    </span>
  );
}
