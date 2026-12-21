import { Check } from 'lucide-react';
import type { MatchMode } from '../hooks/useRecipeMatch';
import type { MissingInfo } from '../utils/ingredientMatch';

/** Line on a recipe card or row: what is still missing for it at home or on the shopping list. */
export function MatchNote({ mode, info }: { mode: MatchMode; info: MissingInfo | undefined }) {
  if (!info) return null;
  const { missing, missingCount: n } = info;
  if (n === 0) {
    return <p className="match-note is-complete"><Check size={15} aria-hidden /> {mode === 'pantry' ? 'Alles da' : 'Alles schon auf der Einkaufsliste'}</p>;
  }
  const names = `${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ' …' : ''}`;
  return (
    <p className="match-note" title={missing.join(', ')}>
      {mode === 'pantry' ? `${n} ${n === 1 ? 'fehlt' : 'fehlen'}` : `+${n} ${n === 1 ? 'Zutat' : 'Zutaten'}`}: {names}
    </p>
  );
}
