import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ArrowUp, Lightbulb, SlidersHorizontal, Square, SquarePen, X } from 'lucide-react';
import { planPrompts, PROMPT_GAP } from '../constants/planChatPrompts';
import type { PlanPrompt } from '../constants/planChatPrompts';
import { useMealPlan } from '../context/MealPlanContext';
import { useAiChat } from '../hooks/useAiChat';
import { useIsMobile } from '../hooks/useIsMobile';
import { usePlanProposal, usePlanSnapshot } from '../hooks/usePlanProposal';
import type { ChatProposal } from '../hooks/usePlanProposal';
import { effortLabel, modelLabel } from '../utils/aiChat';
import type { ChatMessage } from '../utils/aiChat';
import { checkResult, pendingText, refNames, resolveProposal } from '../utils/planChatChanges';
import type { PlanEffect, RawProposal } from '../utils/planChatChanges';
import { linesPerRecipe, openSlots, planChatContext, planRefs, planRemarks, planShopping, withoutRefs } from '../utils/planChatContext';
import type { PlanSnapshot } from '../utils/planChatContext';
import { closePlanChat, promptTaken, usePlanChatState } from '../utils/planChatStore';
import { ChatSettings, ChatTurn } from './ChatParts';
import { PlanProposalCard } from './PlanProposalCard';
import { RecipeDetailModal } from './RecipeDetail';

type Message = ChatMessage<ChatProposal>;
const storageKey = (planId: number) => `planChat:${planId}`;

function readMessages(planId: number): Message[] {
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey(planId)) ?? '[]');
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

/** The conversation of a plan survives a reload (this tab only); a half-written answer does not. */
function useStoredMessages(planId: number) {
  const store = useState<Message[]>(() => readMessages(planId));
  const [messages] = store;
  useEffect(() => {
    if (messages.some(m => m.streaming)) return;
    try {
      if (messages.length) sessionStorage.setItem(storageKey(planId), JSON.stringify(messages.slice(-30)));
      else sessionStorage.removeItem(storageKey(planId));
    } catch { /* full or private mode: the chat works without */ }
  }, [messages, planId]);
  return store;
}

/** Phone: the panel follows the part of the screen the keyboard leaves free (iOS does not resize the page). */
function useKeyboardRoom(active: boolean) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport, el = ref.current;
    if (!active || !viewport || !el) return;
    const place = () => {
      el.style.setProperty('--chat-top', `${viewport.offsetTop}px`);
      el.style.setProperty('--chat-h', `${viewport.height}px`);
    };
    place();
    viewport.addEventListener('resize', place);
    viewport.addEventListener('scroll', place);
    return () => {
      viewport.removeEventListener('resize', place);
      viewport.removeEventListener('scroll', place);
      el.style.removeProperty('--chat-top');
      el.style.removeProperty('--chat-h');
    };
  }, [active]);
  return ref;
}

function Prompts({ snapshot, onChoose }: { snapshot: PlanSnapshot; onChoose: (p: PlanPrompt) => void }) {
  const groups = useMemo(() => promptsFor(snapshot), [snapshot]);
  return (
    <div className="plan-prompts">
      {groups.map(g => (
        <section key={g.title}>
          <h3>{g.title}</h3>
          {g.prompts.map(p => (
            <button key={p.id} type="button" onClick={() => onChoose(p)}>
              <p.icon size={20} aria-hidden />
              <span>{p.label}<small>{p.hint}</small></span>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}

function promptsFor(snapshot: PlanSnapshot) {
  const { buy } = planShopping(snapshot);
  return planPrompts({
    isMenu: snapshot.plan.planType === 'menu', empty: snapshot.plan.entries.length === 0, lines: buy.length,
    singleLines: linesPerRecipe(buy).reduce((n, g) => n + g.lines.length, 0), openMeals: openSlots(snapshot).length, remarks: planRemarks(snapshot).length,
  });
}

/**
 * 💬 Chat about the whole plan: ready-made questions, answers, and changes as proposals
 * (PlanProposalCard). A panel beside the plan, on the phone a page of its own over it. Mounted by
 * App for the active plan; `visible` = a page of that plan is open. Hiding it keeps a running answer.
 */
export function PlanChat({ planId, visible }: { planId: number; visible: boolean }) {
  const snapshot = usePlanSnapshot();
  const state = usePlanChatState();
  const store = useStoredMessages(planId);
  if (!snapshot) return null;
  return <Panel snapshot={snapshot} store={store} open={visible && state.open} promptId={state.promptId} />;
}

function Panel({ snapshot, store, open, promptId }: {
  snapshot: PlanSnapshot;
  store: ReturnType<typeof useStoredMessages>;
  open: boolean;
  promptId: ReturnType<typeof usePlanChatState>['promptId'];
}) {
  const isMobile = useIsMobile();
  const { allMealsForActivePlan } = useMealPlan();
  const { apply, undo } = usePlanProposal();
  const [showPrompts, setShowPrompts] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [recipeId, setRecipeId] = useState<string | null>(null);
  const panelRef = useKeyboardRoom(open && isMobile);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const chat = useAiChat<ChatProposal, RawProposal>({
    store,
    request: () => {
      // References are resolved against the plan the AI was shown, also if it changes meanwhile.
      const refs = planRefs(snapshot);
      return {
        url: '/api/plan-chat',
        body: pending => ({ context: planChatContext(snapshot, refs), pending: pending ? pendingText(pending, refs) : '' }),
        describe: p => ({ title: p.title, changes: p.changes.map((c, i) => `${[c.where, c.text].filter(Boolean).join(': ')}${p.off.includes(i) ? ' (abgewählt)' : ''}`) }),
        toProposal: raw => {
          const proposal = resolveProposal(raw, snapshot, refs);
          return proposal.changes.length ? { ...proposal, off: [], scopes: {} } : null;
        },
        toReply: (reply, proposal) => withoutRefs(reply, refNames(refs, proposal?.drafts)),
        onCheck: options => checkResult(options as Parameters<typeof checkResult>[0], snapshot, refs),
        checkUrl: '/api/plan-chat/checks',
      };
    },
  });
  const { messages, input, setInput, loading, error, setError, elapsed, send, stop, clear, patchMessage, setProposalState, model, effort } = chat;

  // Scroll only the box, and instantly (Safari, see RecipeChat).
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = showPrompts || messages.length === 0 ? 0 : el.scrollHeight;
  }, [messages.length, loading, showPrompts, open]);
  // While the answer grows, follow it only from the end: whoever scrolled up is reading there.
  useEffect(() => {
    const el = bodyRef.current;
    if (el && loading && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  // The input grows with its text.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || !open) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [input, open]);

  useEffect(() => {
    document.documentElement.classList.toggle('has-plan-chat', open);
    return () => document.documentElement.classList.remove('has-plan-chat');
  }, [open]);
  useEffect(() => { if (open && !isMobile) inputRef.current?.focus({ preventScroll: true }); }, [open, isMobile]);

  const choose = (prompt: PlanPrompt) => {
    setShowPrompts(false);
    const gap = prompt.text.indexOf(PROMPT_GAP);
    if (gap < 0) {
      send(prompt.text);
      return;
    }
    setInput(prompt.text);
    // After the text is in the field: select the gap, so typing fills it.
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(gap, gap + PROMPT_GAP.length);
    });
  };

  // Opened with a question by a button elsewhere („Liste verkleinern“).
  useEffect(() => {
    if (!open || !promptId) return;
    promptTaken();
    const prompt = promptsFor(snapshot).flatMap(g => g.prompts).find(p => p.id === promptId);
    if (prompt && !loading) choose(prompt);
    // Only a new question counts, not a changed plan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, promptId]);

  const run = async (index: number, action: () => Promise<Partial<Message>>) => {
    setBusy(index);
    setError(null);
    try {
      patchMessage(index, await action());
    } catch (e) {
      setError(e instanceof TypeError ? 'Keine Verbindung zum Server. Bitte noch einmal versuchen.' : e instanceof Error ? e.message : 'Speichern fehlgeschlagen');
    } finally {
      setBusy(null);
    }
  };
  const applyAt = (i: number, p: ChatProposal, effect: PlanEffect) =>
    run(i, async () => ({ proposalState: 'applied', proposal: { ...p, applied: await apply(p, effect) } }));
  const undoAt = (i: number, p: ChatProposal) =>
    run(i, async () => { await undo(p.applied!); return { proposalState: 'undone', proposal: { ...p, applied: undefined } }; });

  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  };
  const promptsShown = showPrompts || messages.length === 0;
  const recipe = recipeId ? allMealsForActivePlan.find(m => m.id === recipeId) : undefined;

  return (
    <aside className="plan-chat" ref={panelRef} aria-label="Chat zum Plan" onKeyDown={e => { if (e.key === 'Escape' && !recipe) closePlanChat(); }}>
      <header>
        <div>
          <h2>Plan-Chat</h2>
          <p>{snapshot.plan.name}</p>
        </div>
        {messages.length > 0 && (
          <button type="button" className="icon-btn" onClick={() => { clear(); setShowPrompts(false); }} aria-label="Neuer Chat" title="Neuer Chat"><SquarePen size={19} aria-hidden /></button>
        )}
        <button type="button" className="icon-btn" onClick={closePlanChat} aria-label="Chat schließen" title="Schließen"><X size={21} aria-hidden /></button>
      </header>

      <div className="plan-chat-body" ref={bodyRef}>
        {promptsShown ? (
          <>
            {messages.length === 0 && <p className="plan-chat-intro">Frag etwas zu deinem Plan, oder wähle einen Vorschlag. Geändert wird erst, wenn du es übernimmst.</p>}
            <Prompts snapshot={snapshot} onChoose={choose} />
          </>
        ) : messages.map((msg, i) => (
          <ChatTurn key={i} message={msg} elapsed={elapsed}>
            {msg.proposal && (
              <PlanProposalCard
                proposal={msg.proposal} state={msg.proposalState ?? 'open'} snapshot={snapshot} busy={busy === i}
                onChange={patch => patchMessage(i, { proposal: { ...msg.proposal!, ...patch } })}
                onApply={effect => applyAt(i, msg.proposal!, effect)}
                onDiscard={() => setProposalState(i, 'discarded')}
                onUndo={() => undoAt(i, msg.proposal!)}
                onOpenRecipe={setRecipeId}
              />
            )}
          </ChatTurn>
        ))}
        {error && <p className="recipe-chat-error" role="alert">{error}</p>}
      </div>

      <footer>
        <div className="plan-chat-field">
          <textarea ref={inputRef} rows={1} value={input} onChange={e => setInput(e.target.value)} onKeyDown={onKeyDown} enterKeyHint="send"
            aria-label="Nachricht" placeholder="Frage oder Wunsch zum Plan" />
          {loading
            ? <button type="button" onClick={stop} aria-label="Antwort abbrechen" title="Abbrechen"><Square size={15} fill="currentColor" aria-hidden /></button>
            : <button type="button" onClick={() => { setShowPrompts(false); send(); }} disabled={!input.trim()} aria-label="Senden" title="Senden"><ArrowUp size={20} aria-hidden /></button>}
        </div>
        <div className="plan-chat-tools">
          {messages.length > 0 && (
            <button type="button" className="link-btn" aria-pressed={showPrompts} onClick={() => setShowPrompts(s => !s)}>
              <Lightbulb size={16} aria-hidden /> {showPrompts ? 'Zurück zum Chat' : 'Vorschläge'}
            </button>
          )}
          <button type="button" className="link-btn is-quiet" aria-expanded={showSettings} onClick={() => setShowSettings(s => !s)} title="Modell und Denkaufwand">
            <SlidersHorizontal size={15} aria-hidden /> {modelLabel(model)}, {effortLabel(effort)}
          </button>
        </div>
        {showSettings && <ChatSettings model={model} effort={effort} onModel={chat.setModel} onEffort={chat.setEffort} disabled={loading} />}
      </footer>
      {recipe && <RecipeDetailModal meal={recipe} onClose={() => setRecipeId(null)} />}
    </aside>
  );
}
