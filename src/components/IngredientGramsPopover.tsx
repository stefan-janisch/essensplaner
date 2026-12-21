import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import type { Ingredient } from '../types';
import { DayPopover } from './DayPopover';
import { formatGrams, gramsPerUnit, isExactGramUnit } from '../utils/ingredientGrams';

/** „1 Zehen“ reads wrong in the per-unit line. */
const SINGULAR: Record<string, string> = { Zehen: 'Zehe', Scheiben: 'Scheibe', Tassen: 'Tasse', cups: 'cup' };

type Lookup = { state: 'loading' } | { state: 'done'; factor: number } | { state: 'error' };

/**
 * ⚖️ Tap on an amount in the recipe's ingredient list („1 TL“, „2 Stück“, „200 ml“): its weight in
 * grams at the current scale, from the shared density cache (estimate — fixed only for Pfund).
 * `onEdit` (main list only) keeps the old tap action: type an amount, all ingredients rescale.
 */
export function IngredientGramsPopover({ anchorRef, ingredient, scale, amountLabel, onEdit, onClose }: {
  anchorRef: RefObject<HTMLElement | null>;
  ingredient: Ingredient;
  scale: number;
  /** The amount as the list shows it, e.g. „1.5 TL“. */
  amountLabel: string;
  onEdit?: () => void;
  onClose: () => void;
}) {
  const { name, unit } = ingredient;
  // The answer belongs to one name|unit; another ingredient reads as loading until its own arrives.
  const key = `${name}|${unit}`;
  const [result, setResult] = useState<{ key: string; lookup: Lookup } | null>(null);
  const lookup: Lookup = result?.key === key ? result.lookup : { state: 'loading' };

  useEffect(() => {
    let alive = true;
    gramsPerUnit(name, unit).then(
      factor => { if (alive) setResult({ key: `${name}|${unit}`, lookup: { state: 'done', factor } }); },
      () => { if (alive) setResult({ key: `${name}|${unit}`, lookup: { state: 'error' } }); },
    );
    return () => { alive = false; };
  }, [name, unit]);

  const lo = ingredient.amount * scale;
  const hi = ingredient.amountMax != null ? ingredient.amountMax * scale : null;
  const exact = isExactGramUnit(unit);

  return (
    <DayPopover anchorRef={anchorRef} onClose={onClose} label={`${name} in Gramm`} estimatedHeight={150}>
      <div className="grams-popover">
        <div className="grams-popover-source">{amountLabel} {name}</div>
        {lookup.state === 'loading' && <div className="grams-popover-value is-pending">⚖️ rechne um …</div>}
        {lookup.state === 'error' && <div className="grams-popover-empty">Umrechnung gerade nicht möglich – bitte später nochmal tippen.</div>}
        {lookup.state === 'done' && (lookup.factor > 0 ? (
          <>
            <div className="grams-popover-value">{exact ? '=' : '≈'} {formatGrams(lo * lookup.factor, hi != null ? hi * lookup.factor : null)}</div>
            {!exact && (
              <div className="grams-popover-note">
                1 {SINGULAR[unit] ?? unit} ≈ {formatGrams(lookup.factor)} · Schätzwert
              </div>
            )}
          </>
        ) : (
          <div className="grams-popover-empty">Für diese Zutat gibt es keine sinnvolle Umrechnung in Gramm.</div>
        ))}
        {onEdit && (
          <button type="button" className="btn btn-muted grams-popover-edit" onClick={onEdit}
            title="Menge eintippen – alle anderen Zutaten werden mit angepasst">
            ✏️ Menge ändern
          </button>
        )}
      </div>
    </DayPopover>
  );
}
