import { useState, useRef, useEffect, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import { api } from '../api/client';
import { useMealPlan } from '../context/MealPlanContext';
import { getPerMealTargets } from '../utils/nutritionColors';
import { linkNames } from '../utils/subRecipes';
import type { Ingredient, Meal } from '../types/index.js';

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
};
type ProposalState = 'open' | 'applied' | 'variant' | 'discarded' | 'undone';
type ChatModel = 'sol' | 'astra';
type ChatEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
type ReplyMeta = { model: ChatModel; effort: ChatEffort; seconds: number; reasoningTokens: number | null; costUsd: number | null };
type ChatMessage = {
  /** 'note': local feedback for slash commands, never sent to the AI. */
  role: 'user' | 'assistant' | 'note';
  content: string;
  proposal?: Proposal;
  proposalState?: ProposalState;
  /** Id of the variant saved from this proposal. */
  variantId?: string;
  /** Set while the answer streams in. */
  streaming?: boolean;
  phase?: 'thinking' | 'writing' | 'proposal';
  /** The model's reasoning summary (if it reasoned). */
  reasoning?: string;
  meta?: ReplyMeta;
};
type ChatEvent =
  | { type: 'status'; phase: 'thinking' | 'writing' | 'proposal' }
  | { type: 'reasoning'; delta: string }
  | { type: 'text'; delta: string }
  | { type: 'ping' }
  | { type: 'done'; reply: string; proposal: Proposal | null; meta: ReplyMeta; reasoning?: string }
  | { type: 'error'; error: string };
/** What "Rückgängig" restores after a proposal was applied to the recipe. */
type Snapshot = Pick<Meal, 'name' | 'ingredients' | 'shoppingIngredients' | 'recipeText' | 'defaultServings' | 'prepTime' | 'totalTime'>;

// Model and reasoning effort, chosen in the chat like Claude Code's /model and /effort.
// Ids must match server/aiModels.js (CHAT_MODELS, CHAT_EFFORTS).
const MODELS: { id: ChatModel; label: string; hint: string }[] = [
  { id: 'sol', label: 'Sol', hint: 'schnell, günstig' },
  { id: 'astra', label: 'Astra', hint: 'stärkstes Modell, ca. 4× Kosten' },
];
const EFFORTS: { id: ChatEffort; label: string; aliases: string[] }[] = [
  { id: 'low', label: 'Niedrig', aliases: ['niedrig', 'wenig'] },
  { id: 'medium', label: 'Mittel', aliases: ['mittel', 'normal'] },
  { id: 'high', label: 'Hoch', aliases: ['hoch'] },
  { id: 'xhigh', label: 'Sehr hoch', aliases: ['sehr-hoch', 'sehrhoch', 'very-high'] },
  { id: 'max', label: 'Max', aliases: ['maximum'] },
];
const MODEL_KEY = 'recipeChat.model';
const EFFORT_KEY = 'recipeChat.effort';
const modelLabel = (id: ChatModel) => MODELS.find(m => m.id === id)?.label ?? id;
const effortLabel = (id: ChatEffort) => EFFORTS.find(e => e.id === id)?.label ?? id;

function readSetting<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

const HELP = 'Befehle: /model sol|astra · /effort low|medium|high|xhigh|max · /clear (neuer Chat)';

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

function formatMeta(meta: ReplyMeta): string {
  const parts = [modelLabel(meta.model), effortLabel(meta.effort), `${meta.seconds.toLocaleString('de')} s`];
  if (meta.costUsd != null) {
    const cents = meta.costUsd * 100;
    parts.push(cents < 0.1 ? '< 0,1 ct' : `≈ ${cents.toLocaleString('de', { maximumFractionDigits: 1 })} ct`);
  }
  return parts.join(' · ');
}

/** Assistant text: a little markdown (bold, lists) — nothing that could break the bubble. */
function AssistantText({ text }: { text: string }) {
  return (
    <ReactMarkdown allowedElements={['p', 'strong', 'em', 'ul', 'ol', 'li', 'br', 'code']} unwrapDisallowed>
      {text}
    </ReactMarkdown>
  );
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
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [undo, setUndo] = useState<{ index: number; snapshot: Snapshot } | null>(null);
  const [model, setModelState] = useState<ChatModel>(() => readSetting(MODEL_KEY, ['sol', 'astra'] as const, 'sol'));
  const [effort, setEffortState] = useState<ChatEffort>(() => readSetting(EFFORT_KEY, EFFORTS.map(e => e.id), 'medium'));
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const messagesRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  // Height of the input once dragged by its grip (null = default one-liner). A custom grip
  // rather than CSS resize: iOS Safari has no resize handle.
  const [inputHeight, setInputHeight] = useState<number | null>(null);
  const gripDragRef = useRef<{ startY: number; startHeight: number } | null>(null);

  const setModel = (m: ChatModel) => {
    setModelState(m);
    try { localStorage.setItem(MODEL_KEY, m); } catch { /* private mode */ }
  };
  const setEffort = (e: ChatEffort) => {
    setEffortState(e);
    try { localStorage.setItem(EFFORT_KEY, e); } catch { /* private mode */ }
  };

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

  // Seconds counter while the model works (max effort can take a minute or more).
  useEffect(() => {
    if (startedAt == null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

  // Leaving the recipe stops a running request.
  useEffect(() => () => abortRef.current?.abort(), []);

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

  const setProposalState = (index: number, state: ProposalState) =>
    setMessages(prev => prev.map((m, i) => (i === index ? { ...m, proposalState: state } : m)));

  const note = (content: string) => setMessages(prev => [...prev, { role: 'note', content }]);

  /** /model, /effort, /clear — true when the input was a command. */
  const runCommand = (text: string): boolean => {
    if (!text.startsWith('/')) return false;
    const [cmd, ...rest] = text.slice(1).trim().split(/\s+/);
    const arg = rest.join('-').toLocaleLowerCase('de');
    if (cmd === 'model') {
      const m = MODELS.find(x => x.id === arg || x.label.toLocaleLowerCase('de') === arg);
      if (m) {
        setModel(m.id);
        note(`Modell: ${m.label} (${m.hint})`);
      } else {
        note(`Modell: ${modelLabel(model)}. Wechseln mit /model sol oder /model astra.`);
      }
    } else if (cmd === 'effort') {
      const e = EFFORTS.find(x => x.id === arg || x.aliases.includes(arg));
      if (e) {
        setEffort(e.id);
        note(`Denkaufwand: ${e.label}`);
      } else {
        note(`Denkaufwand: ${effortLabel(effort)}. Ändern mit /effort low|medium|high|xhigh|max.`);
      }
    } else if (cmd === 'clear') {
      abortRef.current?.abort();
      setMessages([]);
      setUndo(null);
      setError(null);
    } else {
      note(HELP);
    }
    return true;
  };

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || loading) return;
    setInput('');
    if (runCommand(text)) return;

    const history: ChatMessage[] = [...messages, { role: 'user', content: text }];
    const index = history.length; // the assistant answer's position
    setMessages([...history, { role: 'assistant', content: '', streaming: true, phase: 'thinking' }]);
    setError(null);
    setLoading(true);
    setStartedAt(Date.now());
    setNow(Date.now());

    // A proposal that is still open is the base for follow-up changes ("noch weniger Fett").
    const pending = [...messages].reverse().find(m => m.proposal && m.proposalState === 'open')?.proposal;
    const patch = (fn: (m: ChatMessage) => ChatMessage) =>
      setMessages(prev => prev.map((m, i) => (i === index ? fn(m) : m)));

    const controller = new AbortController();
    abortRef.current = controller;
    let finished = false;
    try {
      await api.stream<ChatEvent>('/api/recipe-chat', {
        messages: history
          .filter(m => m.role !== 'note')
          .slice(-20)
          .map(m => ({
            role: m.role,
            content: m.content,
            // Earlier proposals: what they changed and what the user did with them.
            ...(m.proposal ? { proposal: { name: m.proposal.name, changes: m.proposal.changes, mode: m.proposal.mode }, proposalState: m.proposalState } : {}),
          })),
        mealContext: buildMealContext(meal),
        goals: getPerMealTargets(todayTargets, mealsPerDay),
        allowEdit: canEdit,
        pendingProposal: canEdit ? pending ?? null : null,
        model,
        effort,
      }, ev => {
        switch (ev.type) {
          case 'status':
            patch(m => ({ ...m, phase: ev.phase }));
            break;
          case 'reasoning':
            patch(m => ({ ...m, reasoning: (m.reasoning ?? '') + ev.delta }));
            break;
          case 'text':
            patch(m => ({ ...m, content: m.content + ev.delta }));
            break;
          case 'done':
            finished = true;
            setMessages(prev => prev.map((m, i) => {
              // A newer proposal replaces the open one.
              if (i !== index) return ev.proposal && m.proposalState === 'open' ? { ...m, proposalState: 'discarded' as const } : m;
              return {
                role: 'assistant', content: ev.reply, meta: ev.meta, reasoning: ev.reasoning,
                ...(ev.proposal ? { proposal: ev.proposal, proposalState: 'open' as const } : {}),
              };
            }));
            break;
          case 'error':
            finished = true;
            setError(ev.error);
            setMessages(prev => prev.filter((_, i) => i !== index));
            break;
        }
      }, controller.signal);
      if (!finished) throw new Error('Die Verbindung wurde unterbrochen. Bitte nochmal senden.');
    } catch (err) {
      if (controller.signal.aborted) {
        // Stopped by the user: keep what was already written, drop an empty answer.
        setMessages(prev => prev.flatMap((m, i) => {
          if (i !== index) return [m];
          return m.content ? [{ role: 'assistant' as const, content: `${m.content} …(abgebrochen)` }] : [];
        }));
      } else {
        setError(err instanceof Error ? err.message : 'Fehler beim Chat');
        setMessages(prev => prev.filter((_, i) => i !== index));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
      setStartedAt(null);
    }
    // runCommand only reads state that is also in the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, loading, messages, meal, canEdit, model, effort, todayTargets, mealsPerDay]);

  const stop = () => abortRef.current?.abort();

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
      setMessages(prev => prev.map((m, i) => (i === index ? { ...m, proposalState: 'variant', variantId: variant.id } : m)));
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

  const elapsed = startedAt != null ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0;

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
                <div className="recipe-chat-welcome-hint">{HELP}</div>
              </div>
            )}
            {messages.map((msg, i) => {
              if (msg.role === 'note') {
                return <div key={i} className="recipe-chat-note">{msg.content}</div>;
              }
              const waiting = msg.streaming && !msg.content;
              return (
                <div key={i} className={`recipe-chat-turn recipe-chat-turn-${msg.role}`}>
                  {msg.role === 'assistant' && msg.reasoning && (
                    msg.streaming ? (
                      <div className="recipe-chat-reasoning is-live">💭 {lastParagraph(msg.reasoning)}</div>
                    ) : (
                      <details className="recipe-chat-reasoning">
                        <summary>💭 Überlegungen</summary>
                        <AssistantText text={msg.reasoning} />
                      </details>
                    )
                  )}
                  {waiting ? (
                    <div className="recipe-chat-bubble recipe-chat-bubble-assistant recipe-chat-loading">
                      {msg.phase === 'proposal' ? '✏️ Schreibe Änderungsvorschlag…' : 'Denke nach…'} {elapsed > 2 && <span className="recipe-chat-elapsed">{elapsed} s</span>}
                    </div>
                  ) : (
                    <div className={`recipe-chat-bubble recipe-chat-bubble-${msg.role}`}>
                      {msg.role === 'assistant' ? <AssistantText text={msg.content} /> : msg.content}
                    </div>
                  )}
                  {msg.streaming && msg.content && msg.phase === 'proposal' && (
                    <div className="recipe-chat-loading recipe-chat-status">✏️ Schreibe Änderungsvorschlag… <span className="recipe-chat-elapsed">{elapsed} s</span></div>
                  )}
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
                      onOpenVariant={msg.variantId && onOpenMeal ? () => onOpenMeal(msg.variantId!) : undefined}
                    />
                  )}
                  {msg.meta && <div className="recipe-chat-meta">{formatMeta(msg.meta)}</div>}
                </div>
              );
            })}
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
                onClick={send}
                disabled={!input.trim()}
              >
                Senden
              </button>
            )}
          </div>
          <div className="recipe-chat-settings">
            <label>
              Modell
              <select value={model} onChange={e => setModel(e.target.value as ChatModel)} disabled={loading}>
                {MODELS.map(m => <option key={m.id} value={m.id}>{m.label} – {m.hint}</option>)}
              </select>
            </label>
            <label>
              Denkaufwand
              <select value={effort} onChange={e => setEffort(e.target.value as ChatEffort)} disabled={loading}>
                {EFFORTS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
            </label>
          </div>
        </>
      )}
    </div>
  );
}

/** The paragraph the model is reasoning about right now (summaries come as "**Titel**\n\nText"). */
function lastParagraph(text: string): string {
  const parts = text.split(/\n\n+/).map(p => p.replace(/\*\*/g, '').trim()).filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  return last.length > 220 ? `…${last.slice(-220)}` : last;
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
