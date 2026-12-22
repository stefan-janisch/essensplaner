import { useState, useRef, useEffect } from 'react';
import { api } from '../api/client';
import { useMealPlan } from '../context/MealPlanContext';
import { useAiChat } from '../hooks/useAiChat';
import { CHAT_HELP } from '../utils/aiChat';
import type { ProposalState } from '../utils/aiChat';
import { getPerMealTargets } from '../utils/nutritionColors';
import { linkNames } from '../utils/subRecipes';
import type { Ingredient, Meal } from '../types/index.js';
import { ChatSettings, ChatTurn } from './ChatParts';

/** A complete changed recipe the AI proposes; applied through the regular ingredient parser. */
type Proposal = {
  /** 'variant': the user asked for an additional version — saving as variant is the main action. */
  mode?: 'update' | 'variant';
  name: string;
  servings: number;
  ingredientText: string;
  recipeText: string;
  prepTime: number | null;
  totalTime: number | null;
  changes: string[];
  /** Id of the variant saved from this proposal. */
  variantId?: string;
};
/** What "Rückgängig" restores after a proposal was applied to the recipe. */
type Snapshot = Pick<Meal, 'name' | 'ingredients' | 'shoppingIngredients' | 'recipeText' | 'defaultServings' | 'prepTime' | 'totalTime'>;

function buildMealContext(meal: Meal) {
  return {
    name: meal.name,
    ingredients: meal.ingredients,
    subRecipes: linkNames(meal.subRecipes),
    defaultServings: meal.defaultServings,
    category: meal.category,
    tags: meal.tags,
    recipeText: meal.recipeText,
    comment: meal.comment,
    prepTime: meal.prepTime,
    totalTime: meal.totalTime,
    nutritionPerServing: meal.nutritionPerServing,
    portionWeight: meal.portionWeight,
  };
}

const normalize = (s: string) => s.toLocaleLowerCase('de').replace(/,/g, '.').replace(/\s+/g, ' ').trim();

function formatIngredient(i: Ingredient): string {
  if (i.unit === 'NB' || i.unit === 'Nach Belieben') return `${i.name} (nach Belieben)`;
  const amount = i.amountMax != null ? `${i.amount}-${i.amountMax}` : String(i.amount);
  return `${amount} ${i.unit} ${i.name}`.trim();
}

/** Proposal lines marked as new/changed, plus current ingredients that no longer appear. */
function diffIngredients(current: Ingredient[], proposalText: string) {
  const currentLines = new Set(current.map(i => normalize(formatIngredient(i))));
  // Subheading lines („Für den Teig:“) are only changes if the recipe didn't have that heading.
  const currentSections = new Set(current.map(i => normalize(i.section ?? '')).filter(Boolean));
  const isHeading = (line: string) => /:\s*$/.test(line);
  const lines = proposalText.split('\n').map(l => l.replace(/^[-•*]\s*/, '').trim()).filter(Boolean);
  const proposalNorm = lines.map(normalize);
  return {
    lines: lines.map((text, i) => ({
      text,
      changed: isHeading(text)
        ? !currentSections.has(normalize(text.replace(/:\s*$/, '')))
        : !currentLines.has(proposalNorm[i]),
    })),
    removed: current
      .filter(i => !proposalNorm.some(l => l.includes(normalize(i.name))))
      .map(i => i.name),
  };
}

/**
 * Recipe assistant in the recipe view: answers questions and — for the user's own recipes —
 * changes the recipe on request ("mach es vegetarisch", "für 4 Personen"). A change arrives as a
 * proposal (the AI's propose_recipe tool) that is applied, saved as a variant or discarded; an
 * applied one can be undone. Model (Sol/Astra) and reasoning effort are picked in the chat.
 */
export function RecipeChat({ meal, canEdit = false, onOpenMeal, onGuardChange }: {
  meal: Meal;
  canEdit?: boolean;
  /** Opens a recipe (a variant saved here) — e.g. on top of the recipe view. */
  onOpenMeal?: (mealId: string) => void;
  /** true while leaving would lose the open chat — the recipe view then asks before closing. */
  onGuardChange?: (guard: boolean) => void;
}) {
  const { updateMeal, duplicateMeal, todayTargets, mealsPerDay } = useMealPlan();
  const [busy, setBusy] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [undo, setUndo] = useState<{ index: number; snapshot: Snapshot } | null>(null);
  const {
    messages, input, setInput, loading, error, setError, model, setModel, effort, setEffort,
    elapsed, send, stop, patchMessage, setProposalState,
  } = useAiChat<Proposal, Proposal>({
    request: () => ({
      url: '/api/recipe-chat',
      body: pending => ({
        mealContext: buildMealContext(meal),
        goals: getPerMealTargets(todayTargets, mealsPerDay),
        allowEdit: canEdit,
        pendingProposal: canEdit ? pending : null,
      }),
      describe: p => ({ name: p.name, changes: p.changes, mode: p.mode }),
      toProposal: raw => raw,
    }),
    onClear: () => setUndo(null),
  });
  const messagesRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Height of the input once dragged by its grip (null = default one-liner). A custom grip
  // rather than CSS resize: iOS Safari has no resize handle.
  const [inputHeight, setInputHeight] = useState<number | null>(null);
  const gripDragRef = useRef<{ startY: number; startHeight: number } | null>(null);

  // Scroll only the chat box, and instantly: Safari did not repaint the box when the reply arrived
  // during a smooth scrollIntoView — "Denke nach…" stayed on screen until the chat was reopened.
  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  useEffect(() => {
    if (expanded && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [expanded]);

  const clampInputHeight = (h: number) => Math.max(36, Math.min(Math.round(window.innerHeight * 0.6), Math.round(h)));
  const onGripPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const ta = textareaRef.current;
    if (!ta) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    gripDragRef.current = { startY: e.clientY, startHeight: ta.offsetHeight };
  };
  const onGripPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = gripDragRef.current;
    if (drag) setInputHeight(clampInputHeight(drag.startHeight + e.clientY - drag.startY));
  };
  const onGripPointerEnd = () => { gripDragRef.current = null; };
  const onGripKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const current = textareaRef.current?.offsetHeight ?? 36;
    setInputHeight(clampInputHeight(current + (e.key === 'ArrowDown' ? 24 : -24)));
  };

  // The conversation lives only here: while the chat is open with something in it (messages,
  // typed text, a running answer), reloading or closing the tab asks first — and so does the
  // recipe view (onGuardChange).
  const guard = expanded && (messages.length > 0 || input.trim() !== '' || loading);
  useEffect(() => {
    onGuardChange?.(guard);
    if (!guard) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ''; // older browsers only show the prompt with a returnValue
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [guard, onGuardChange]);

  const parse = async (proposal: Proposal) => {
    const parsed = await api.post<{ ingredients: Ingredient[]; shoppingIngredients: Ingredient[] }>(
      '/api/parse-ingredients', { ingredientText: proposal.ingredientText },
    );
    if (!parsed.ingredients?.length) throw new Error('Die Zutaten konnten nicht gelesen werden.');
    return parsed;
  };

  const fields = (proposal: Proposal, parsed: { ingredients: Ingredient[]; shoppingIngredients: Ingredient[] }) => ({
    name: proposal.name,
    ingredients: parsed.ingredients,
    shoppingIngredients: parsed.shoppingIngredients?.length ? parsed.shoppingIngredients : undefined,
    recipeText: proposal.recipeText || meal.recipeText,
    defaultServings: proposal.servings,
    prepTime: proposal.prepTime != null ? Math.round(proposal.prepTime) : meal.prepTime,
    totalTime: proposal.totalTime != null ? Math.round(proposal.totalTime) : meal.totalTime,
  });

  const apply = async (index: number, proposal: Proposal) => {
    setBusy(index);
    setError(null);
    try {
      const parsed = await parse(proposal);
      const snapshot: Snapshot = {
        name: meal.name, ingredients: meal.ingredients, shoppingIngredients: meal.shoppingIngredients,
        recipeText: meal.recipeText, defaultServings: meal.defaultServings, prepTime: meal.prepTime, totalTime: meal.totalTime,
      };
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { id: _, ...rest } = meal;
      await updateMeal(meal.id, { ...rest, ...fields(proposal, parsed) }, { source: 'chat' });
      setUndo({ index, snapshot });
      setProposalState(index, 'applied');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Übernehmen fehlgeschlagen');
    } finally {
      setBusy(null);
    }
  };

  const saveVariant = async (index: number, proposal: Proposal) => {
    setBusy(index);
    setError(null);
    try {
      const parsed = await parse(proposal);
      const variant = await duplicateMeal(meal.id, fields(proposal, parsed), { source: 'chat' });
      if (!variant) throw new Error('Variante konnte nicht gespeichert werden');
      patchMessage(index, { proposalState: 'variant', proposal: { ...proposal, variantId: variant.id } });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Speichern fehlgeschlagen');
    } finally {
      setBusy(null);
    }
  };

  const undoApply = async () => {
    if (!undo) return;
    setBusy(undo.index);
    try {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { id: _, ...rest } = meal;
      await updateMeal(meal.id, { ...rest, ...undo.snapshot, shoppingIngredients: undo.snapshot.shoppingIngredients ?? [] }, { source: 'edit' });
      setProposalState(undo.index, 'undone');
      setUndo(null);
    } finally {
      setBusy(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className="recipe-chat">
      <button
        className="recipe-chat-toggle"
        onClick={() => setExpanded(!expanded)}
      >
        💬 KI-Assistent{canEdit ? ' – fragen oder ändern' : ''} {expanded ? '▾' : '▸'}
      </button>

      {expanded && (
        <>
          <div className="recipe-chat-messages" ref={messagesRef}>
            {messages.length === 0 && !loading && (
              <div className="recipe-chat-welcome">
                {canEdit
                  ? 'Frag mich etwas zum Rezept – oder sag, was ich ändern soll: z.B. „mach es vegetarisch“, „für 3 Personen“, „mehr Protein“, „mach eine vegane Variante“.'
                  : 'Frag mich etwas zum Rezept — z.B. Ersatzzutaten, Varianten oder Kochtipps.'}
                <div className="recipe-chat-welcome-hint">{CHAT_HELP}</div>
              </div>
            )}
            {messages.map((msg, i) => (
              <ChatTurn key={i} message={msg} elapsed={elapsed}>
                {msg.proposal && (
                  <ProposalCard
                    proposal={msg.proposal}
                    state={msg.proposalState ?? 'open'}
                    current={meal}
                    busy={busy === i}
                    canUndo={undo?.index === i}
                    onApply={() => apply(i, msg.proposal!)}
                    onVariant={() => saveVariant(i, msg.proposal!)}
                    onDiscard={() => setProposalState(i, 'discarded')}
                    onUndo={undoApply}
                    onOpenVariant={msg.proposal.variantId && onOpenMeal ? () => onOpenMeal(msg.proposal!.variantId!) : undefined}
                  />
                )}
              </ChatTurn>
            ))}
            {error && (
              <div className="recipe-chat-error">{error}</div>
            )}
          </div>
          <div className="recipe-chat-input">
            <div className="recipe-chat-input-field">
              <textarea
                ref={textareaRef}
                className="input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={canEdit ? 'Frage, Änderungswunsch oder /model, /effort…' : 'Frag mich etwas zum Rezept…'}
                rows={1}
                disabled={loading}
                style={inputHeight != null ? { height: inputHeight, maxHeight: 'none' } : undefined}
              />
              <div
                className="recipe-chat-grip"
                role="separator"
                aria-orientation="horizontal"
                aria-label="Eingabefeld größer oder kleiner ziehen"
                title="Ziehen, um das Eingabefeld zu vergrößern"
                tabIndex={0}
                onPointerDown={onGripPointerDown}
                onPointerMove={onGripPointerMove}
                onPointerUp={onGripPointerEnd}
                onPointerCancel={onGripPointerEnd}
                onKeyDown={onGripKeyDown}
                onDoubleClick={() => setInputHeight(null)}
              />
            </div>
            {loading ? (
              <button className="btn btn-muted btn-sm" onClick={stop}>Stopp</button>
            ) : (
              <button
                className="btn btn-primary btn-sm"
                onClick={() => send()}
                disabled={!input.trim()}
              >
                Senden
              </button>
            )}
          </div>
          <ChatSettings model={model} effort={effort} onModel={setModel} onEffort={setEffort} disabled={loading} />
        </>
      )}
    </div>
  );
}

function ProposalCard({ proposal, state, current, busy, canUndo, onApply, onVariant, onDiscard, onUndo, onOpenVariant }: {
  proposal: Proposal;
  state: ProposalState;
  current: Meal;
  busy: boolean;
  canUndo: boolean;
  onApply: () => void;
  onVariant: () => void;
  onDiscard: () => void;
  onUndo: () => void;
  onOpenVariant?: () => void;
}) {
  const [showIngredients, setShowIngredients] = useState(false);
  const diff = diffIngredients(current.ingredients, proposal.ingredientText);
  const servingsChanged = proposal.servings !== current.defaultServings;
  const nameChanged = proposal.name !== current.name;
  const isVariant = proposal.mode === 'variant';

  return (
    <div className={`recipe-proposal recipe-proposal-${state}`}>
      <div className="recipe-proposal-title">
        {isVariant ? '➕ Neue Variante' : '✏️ Änderungsvorschlag'}
        {state === 'applied' && <span className="recipe-proposal-badge">✓ übernommen</span>}
        {state === 'variant' && <span className="recipe-proposal-badge">✓ als Variante gespeichert</span>}
        {state === 'discarded' && <span className="recipe-proposal-badge is-muted">verworfen</span>}
        {state === 'undone' && <span className="recipe-proposal-badge is-muted">rückgängig gemacht</span>}
      </div>
      {(nameChanged || servingsChanged) && (
        <div className="recipe-proposal-meta">
          {nameChanged && <>„{proposal.name}“</>}
          {nameChanged && servingsChanged && ' · '}
          {servingsChanged && <>{proposal.servings} Portionen statt {current.defaultServings}</>}
        </div>
      )}
      {proposal.changes.length > 0 && (
        <ul className="recipe-proposal-changes">
          {proposal.changes.map((c, i) => <li key={i}>{c}</li>)}
        </ul>
      )}
      <button type="button" className="btn-ghost recipe-proposal-toggle" onClick={() => setShowIngredients(v => !v)}>
        {showIngredients ? '▾' : '▸'} Zutaten ({diff.lines.length}{diff.lines.some(l => l.changed) ? `, ${diff.lines.filter(l => l.changed).length} neu/geändert` : ''})
      </button>
      {showIngredients && (
        <ul className="recipe-proposal-ingredients">
          {diff.lines.map((l, i) => <li key={i} className={l.changed ? 'is-changed' : undefined}>{l.text}</li>)}
          {diff.removed.map(name => <li key={`rm-${name}`} className="is-removed">{name}</li>)}
        </ul>
      )}
      {state === 'open' && (
        <div className="recipe-proposal-actions">
          {isVariant ? (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={onVariant} disabled={busy}>
                {busy ? 'Speichere…' : 'Als Variante speichern'}
              </button>
              <button type="button" className="btn btn-muted btn-sm" onClick={onApply} disabled={busy}>Original ändern</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={onApply} disabled={busy}>
                {busy ? 'Speichere…' : 'Übernehmen'}
              </button>
              <button type="button" className="btn btn-muted btn-sm" onClick={onVariant} disabled={busy}>Als Variante</button>
            </>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onDiscard} disabled={busy}>Verwerfen</button>
        </div>
      )}
      {state === 'variant' && onOpenVariant && (
        <div className="recipe-proposal-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenVariant}>Variante ansehen →</button>
          <span className="recipe-proposal-hint">Nährwerte werden gerade berechnet.</span>
        </div>
      )}
      {state === 'applied' && canUndo && (
        <div className="recipe-proposal-actions">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onUndo} disabled={busy}>
            {busy ? '…' : 'Rückgängig'}
          </button>
          <span className="recipe-proposal-hint">Nährwerte werden neu geschätzt.</span>
        </div>
      )}
    </div>
  );
}
