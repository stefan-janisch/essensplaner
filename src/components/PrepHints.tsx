import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import type { PrepHint } from '../utils/planAhead';

/** „Vorab für Dienstag · Hummus: Die Kichererbsen über Nacht einweichen …“ under a plan day. */
export function PrepHints({ date, hints }: { date: string; hints: PrepHint[] }) {
  return (
    <ul className="plan-prep-hints">
      {hints.map(h => (
        <li key={`${h.mealId}|${h.forDate}|${h.text}`}>
          <strong>Vorab{h.forDate !== date ? ` für ${format(parseISO(h.forDate), 'EEEE', { locale: de })}` : ''}</strong>
          <span><b>{h.mealName}:</b> {h.text}</span>
        </li>
      ))}
    </ul>
  );
}
