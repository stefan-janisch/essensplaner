import { useMemo, useState } from 'react';
import { ChevronDown, ShoppingBasket } from 'lucide-react';
import type { ChatProposal, DraftScope } from '../hooks/usePlanProposal';
import type { ProposalState } from '../utils/aiChat';
import { formatValue } from '../utils/displayFormat';
import { changeEffect } from '../utils/planChatChanges';
import type { PlanDraft, PlanEffect } from '../utils/planChatChanges';
import type { PlanSnapshot } from '../utils/planChatContext';
import { FormattedRecipeText } from './RecipeText';
import { Choice } from './SettingsParts';

const STATE_LABEL: Partial<Record<ProposalState, string>> = {
  applied: 'übernommen', discarded: 'verworfen', undone: 'rückgängig gemacht',
};

/** What the chosen changes do: length of the shopping list, days with other calories or protein. */
function Effect({ effect }: { effect: PlanEffect }) {
  const [open, setOpen] = useState(false);
  const lines = effect.dropped.length + effect.added.length;
  if (lines === 0 && effect.days.length === 0 && effect.amounts.length === 0) return null;
  const diff = effect.after - effect.before;
  return (
    <div className="plan-effect">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <ShoppingBasket size={17} aria-hidden />
        <span>
          <strong>{diff === 0 ? `Einkauf bleibt bei ${effect.after} Zutaten` : `Einkauf: ${effect.before} → ${effect.after} Zutaten`}</strong>
          {effect.days.length > 0 && <small>Nährwerte ändern sich an {effect.days.length === 1 ? 'einem Tag' : `${effect.days.length} Tagen`}</small>}
        </span>
        <ChevronDown size={17} aria-hidden />
      </button>
      {open && (
        <dl>
          {effect.dropped.length > 0 && <><dt>Fällt weg</dt><dd>{effect.dropped.join(', ')}</dd></>}
          {effect.added.length > 0 && <><dt>Kommt dazu</dt><dd>{effect.added.join(', ')}</dd></>}
          {effect.amounts.length > 0 && <><dt>Andere Mengen</dt><dd>{effect.amounts.join(', ')}</dd></>}
          {effect.days.map(d => (
            <div key={d.date}>
              <dt>{d.label} pro Person</dt>
              <dd>
                {formatValue(d.before?.kcal ?? 0)} → {formatValue(d.after?.kcal ?? 0)} kcal,{' '}
                {formatValue(d.before?.protein ?? 0)} → {formatValue(d.after?.protein ?? 0)} g Protein
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** A recipe the AI wrote: what is different, the whole recipe on tap, and where it goes. */
function Draft({ draft, scope, editable, onScope }: { draft: PlanDraft; scope: DraftScope; editable: boolean; onScope: (s: DraftScope) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="plan-draft">
      <strong>{draft.name}</strong>
      <small>{draft.basedOnName ? `angepasst aus „${draft.basedOnName}“` : 'neues Rezept'}, {draft.servings} {draft.servings === 1 ? 'Portion' : 'Portionen'}{draft.kcal > 0 && `, etwa ${draft.kcal} kcal und ${draft.protein} g Protein`}</small>
      {draft.changes.length > 0 && <ul>{draft.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>}
      <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? 'Rezept ausblenden' : 'Rezept ansehen'}</button>
      {open && (
        <div className="plan-draft-recipe">
          <ul>{draft.ingredients.map((line, i) => <li key={i} className={/:\s*$/.test(line) ? 'is-heading' : undefined}>{line}</li>)}</ul>
          <FormattedRecipeText text={draft.recipeText} />
        </div>
      )}
      {editable && (
        <Choice
          label={`Wohin mit „${draft.name}“`} hideLabel value={scope} onChange={onScope}
          options={[
            { value: 'plan', label: 'Nur für diesen Plan' },
            { value: 'recipes', label: draft.canReplace ? 'Original ändern' : 'In meine Rezepte' },
          ]}
        />
      )}
    </div>
  );
}

/** Changes the AI proposes: each can be switched off, the effect follows, nothing happens before „Übernehmen“. */
export function PlanProposalCard({ proposal, state, snapshot, busy, onChange, onApply, onDiscard, onUndo, onOpenRecipe }: {
  proposal: ChatProposal;
  state: ProposalState;
  snapshot: PlanSnapshot;
  busy: boolean;
  onChange: (patch: Partial<ChatProposal>) => void;
  onApply: (effect: PlanEffect) => void;
  onDiscard: () => void;
  onUndo: () => void;
  onOpenRecipe: (mealId: string) => void;
}) {
  const { changes, drafts, off, scopes, applied, problems } = proposal;
  const open = state === 'open';
  const chosen = useMemo(() => changes.filter((_, i) => !off.includes(i)), [changes, off]);
  const live = useMemo(() => (open ? changeEffect(snapshot, chosen, drafts) : null), [open, snapshot, chosen, drafts]);
  const effect = open ? live : state === 'applied' ? applied?.effect : null;
  const usedDrafts = new Set(chosen.flatMap(c => c.drafts));
  const toggle = (i: number) => onChange({ off: off.includes(i) ? off.filter(x => x !== i) : [...off, i] });

  return (
    <section className={`plan-proposal is-${state}`} aria-label={`Vorschlag: ${proposal.title}`}>
      <header>
        <strong>{proposal.title}</strong>
        {STATE_LABEL[state] && <span>{STATE_LABEL[state]}</span>}
      </header>
      <ul className="plan-changes">
        {changes.map((change, i) => {
          const on = !off.includes(i);
          const text = <span>{change.where && <small>{change.where}</small>}{change.text}</span>;
          return (
            <li key={i} className={on ? undefined : 'is-off'}>
              {open ? <label><input type="checkbox" checked={on} disabled={busy} onChange={() => toggle(i)} />{text}</label> : text}
              {change.recipeId && (
                <button type="button" className="link-btn" onClick={() => onOpenRecipe(change.recipeId!)} aria-label={`Rezept ansehen: ${change.text}`}>Ansehen</button>
              )}
            </li>
          );
        })}
      </ul>
      {drafts.filter(d => usedDrafts.has(d.key)).map(draft => (
        <Draft key={draft.key} draft={draft} scope={scopes[draft.key] ?? 'plan'} editable={open && !busy}
          onScope={s => onChange({ scopes: { ...scopes, [draft.key]: s } })} />
      ))}
      {effect && <Effect effect={effect} />}
      {open && problems.length > 0 && (
        <p className="plan-proposal-note">{problems.length === 1 ? 'Eine Änderung passte' : `${problems.length} Änderungen passten`} nicht zum Plan und {problems.length === 1 ? 'fehlt' : 'fehlen'} hier.</p>
      )}
      {open && (
        <footer>
          <button type="button" className="btn btn-primary" disabled={busy || chosen.length === 0} onClick={() => live && onApply(live)}>{busy ? 'Speichere …' : 'Übernehmen'}</button>
          <button type="button" className="btn btn-outline" disabled={busy} onClick={onDiscard}>Verwerfen</button>
        </footer>
      )}
      {state === 'applied' && applied && (
        <footer><button type="button" className="btn btn-outline" disabled={busy} onClick={onUndo}>{busy ? 'Einen Moment …' : 'Rückgängig'}</button></footer>
      )}
    </section>
  );
}
