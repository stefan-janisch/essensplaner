import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { formatValue } from '../utils/displayFormat';

/**
 * [−] 4 Personen [+]. The buttons go to the next whole number (1,6 → 2), a tap on the number opens
 * a field for any other amount.
 */
export function Stepper({ value, onChange, min = 1, max = 99, unit, label }: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  /** Text behind the number, e.g. „Personen“. */
  unit?: string;
  label: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const set = (n: number) => { if (Number.isFinite(n) && (n > 0 || n === min)) onChange(Math.min(max, n)); };
  const commit = () => {
    if (draft !== null && draft.trim()) set(parseFloat(draft.replace(',', '.')));
    setDraft(null);
  };
  return (
    <span className="stepper" role="group" aria-label={label}>
      <button type="button" onClick={() => set(Math.max(min, Math.ceil(value - 0.01) - 1))} disabled={value <= min} aria-label={`${label}: weniger`}>
        <Minus size={16} aria-hidden />
      </button>
      {draft !== null ? (
        <input type="text" inputMode="decimal" autoFocus value={draft} aria-label={label}
          onFocus={e => e.target.select()}
          onChange={e => setDraft(e.target.value)} onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { e.stopPropagation(); setDraft(null); } }} />
      ) : (
        <button type="button" className="stepper-value" onClick={() => setDraft(formatValue(value))} title="Zahl eingeben" aria-live="polite">
          <strong>{formatValue(value)}</strong>{unit && ` ${unit}`}
        </button>
      )}
      <button type="button" onClick={() => set(Math.floor(value + 0.01) + 1)} disabled={value >= max} aria-label={`${label}: mehr`}>
        <Plus size={16} aria-hidden />
      </button>
    </span>
  );
}
