import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { api } from '../api/client';
import {
  CHAT_HELP, effortLabel, EFFORTS, modelLabel, MODELS, readEffort, readModel, saveEffort, saveModel,
} from '../utils/aiChat';
import type { ChatEffort, ChatEvent, ChatMessage, ChatModel, ProposalState } from '../utils/aiChat';

/** One request: what goes to the server and how to read what comes back. */
export type ChatRequest<P, Raw> = {
  url: string;
  /** Request body besides messages, model and effort. `pending` = the proposal still open. */
  body: (pending: P | null) => Record<string, unknown>;
  /** A proposal as sent back with the history. */
  describe: (proposal: P) => Record<string, unknown>;
  toProposal: (raw: Raw) => P | null;
  /** Cleans the finished answer. */
  toReply?: (reply: string, proposal: P | null) => string;
  /** The model wants something computed here (plan chat): the text it gets. */
  onCheck?: (options: unknown[]) => string;
  /** Where the results of checks go, + `/:id`. */
  checkUrl?: string;
};

type State<P> = [ChatMessage<P>[], Dispatch<SetStateAction<ChatMessage<P>[]>>];

/**
 * A conversation with the AI over an NDJSON stream (server/chatStream.js): messages with streamed
 * text, reasoning and proposals, stop, seconds counter, model and effort, slash commands.
 * `request()` is called when a message is sent, so it always sees the current data.
 * The messages live in `store` if given (kept outside the component), else here.
 */
export function useAiChat<P, Raw>({ request, onClear, store }: {
  request: () => ChatRequest<P, Raw>;
  onClear?: () => void;
  store?: State<P>;
}) {
  const own = useState<ChatMessage<P>[]>([]);
  const [messages, setMessages] = store ?? own;
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [model, setModelState] = useState<ChatModel>(readModel);
  const [effort, setEffortState] = useState<ChatEffort>(readEffort);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const abortRef = useRef<AbortController | null>(null);

  const setModel = (m: ChatModel) => { setModelState(m); saveModel(m); };
  const setEffort = (e: ChatEffort) => { setEffortState(e); saveEffort(e); };

  // Seconds counter while the model works (max effort can take a minute or more).
  useEffect(() => {
    if (startedAt == null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

  // Leaving the chat stops a running request.
  useEffect(() => () => abortRef.current?.abort(), []);
  const stop = useCallback(() => abortRef.current?.abort(), []);

  const patchMessage = useCallback((index: number, patch: Partial<ChatMessage<P>>) =>
    setMessages(prev => prev.map((m, i) => (i === index ? { ...m, ...patch } : m))), [setMessages]);
  const setProposalState = useCallback((index: number, proposalState: ProposalState) => patchMessage(index, { proposalState }), [patchMessage]);

  const clear = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    onClear?.();
  }, [onClear, setMessages]);

  /** /model, /effort, /clear — true when the input was a command. */
  const runCommand = (text: string): boolean => {
    if (!text.startsWith('/')) return false;
    const note = (content: string) => setMessages(prev => [...prev, { role: 'note', content }]);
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
      clear();
    } else {
      note(CHAT_HELP);
    }
    return true;
  };

  /** Sends the typed text, or `prompt` instead of it. */
  const send = async (prompt?: string) => {
    const text = (prompt ?? input).trim();
    if (!text || loading) return;
    if (prompt === undefined) setInput('');
    if (runCommand(text)) return;

    const { url, body, describe, toProposal, toReply, onCheck, checkUrl } = request();
    const history: ChatMessage<P>[] = [...messages, { role: 'user', content: text }];
    const index = history.length; // the assistant answer's position
    setMessages([...history, { role: 'assistant', content: '', streaming: true, phase: 'thinking' }]);
    setError(null);
    setLoading(true);
    setStartedAt(Date.now());
    setNow(Date.now());

    // A proposal that is still open is the base for follow-up changes ("noch weniger Fett").
    const pending = [...messages].reverse().find(m => m.proposal && m.proposalState === 'open')?.proposal ?? null;
    const patch = (fn: (m: ChatMessage<P>) => ChatMessage<P>) => setMessages(prev => prev.map((m, i) => (i === index ? fn(m) : m)));
    const drop = () => setMessages(prev => prev.filter((_, i) => i !== index));

    const controller = new AbortController();
    abortRef.current = controller;
    let finished = false;
    try {
      await api.stream<ChatEvent<Raw>>(url, {
        messages: history
          .filter(m => m.role !== 'note')
          .slice(-20)
          .map(m => ({
            role: m.role,
            content: m.content,
            // Earlier proposals: what they changed and what the user did with them.
            ...(m.proposal ? { proposal: describe(m.proposal), proposalState: m.proposalState } : {}),
          })),
        ...body(pending),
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
          case 'check': {
            let result: string;
            try {
              result = onCheck?.(ev.options) ?? '';
            } catch (e) {
              console.error('Chat check failed:', e);
              result = 'Die Berechnung ist fehlgeschlagen. Nenne keine Zahlen zur Wirkung.';
            }
            api.post(`${checkUrl}/${ev.id}`, { result }).catch(() => { /* the server continues without it */ });
            break;
          }
          case 'done': {
            finished = true;
            const proposal = ev.proposal ? toProposal(ev.proposal) : null;
            const content = toReply ? toReply(ev.reply, proposal) : ev.reply;
            setMessages(prev => prev.map((m, i) => {
              // A newer proposal replaces the open one.
              if (i !== index) return proposal && m.proposalState === 'open' ? { ...m, proposalState: 'discarded' as const } : m;
              return { role: 'assistant', content, meta: ev.meta, reasoning: ev.reasoning, ...(proposal ? { proposal, proposalState: 'open' as const } : {}) };
            }));
            break;
          }
          case 'error':
            finished = true;
            setError(ev.error);
            drop();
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
        // A TypeError is a failed or broken fetch („Failed to fetch“, Safari: „Load failed“).
        setError(err instanceof TypeError ? 'Keine Verbindung zum Server. Bitte noch einmal versuchen.' : err instanceof Error ? err.message : 'Fehler beim Chat');
        drop();
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
      setStartedAt(null);
    }
  };

  const elapsed = startedAt != null ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0;
  return {
    messages, input, setInput, loading, error, setError, model, setModel, effort, setEffort,
    elapsed, send, stop, clear, patchMessage, setProposalState,
  };
}
