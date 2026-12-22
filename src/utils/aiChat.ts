/** Shared by the recipe chat and the plan chat: message types, models, effort levels, commands. */

export type ChatModel = 'sol' | 'astra';
export type ChatEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ChatPhase = 'thinking' | 'writing' | 'proposal' | 'checking';
export type ReplyMeta = { model: ChatModel; effort: ChatEffort; seconds: number; reasoningTokens: number | null; costUsd: number | null };
export type ProposalState = 'open' | 'applied' | 'variant' | 'discarded' | 'undone';

export type ChatMessage<P> = {
  /** 'note': local feedback for slash commands, never sent to the AI. */
  role: 'user' | 'assistant' | 'note';
  content: string;
  proposal?: P;
  proposalState?: ProposalState;
  /** Set while the answer streams in. */
  streaming?: boolean;
  phase?: ChatPhase;
  /** The model's reasoning summary (if it reasoned). */
  reasoning?: string;
  meta?: ReplyMeta;
};

/** One line of the answer stream (server/chatStream.js). `Raw` = the proposal as the server sends it. */
export type ChatEvent<Raw> =
  | { type: 'status'; phase: ChatPhase }
  | { type: 'reasoning'; delta: string }
  | { type: 'text'; delta: string }
  | { type: 'ping' }
  | { type: 'check'; id: string; options: unknown[] }
  | { type: 'done'; reply: string; proposal: Raw | null; meta: ReplyMeta; reasoning?: string }
  | { type: 'error'; error: string };

// Model and reasoning effort, chosen in the chat like Claude Code's /model and /effort.
// Ids must match server/aiModels.js (CHAT_MODELS, CHAT_EFFORTS).
export const MODELS: { id: ChatModel; label: string; hint: string }[] = [
  { id: 'sol', label: 'Sol', hint: 'schnell, günstig' },
  { id: 'astra', label: 'Astra', hint: 'stärkstes Modell, ca. 4× Kosten' },
];
export const EFFORTS: { id: ChatEffort; label: string; aliases: string[] }[] = [
  { id: 'low', label: 'Niedrig', aliases: ['niedrig', 'wenig'] },
  { id: 'medium', label: 'Mittel', aliases: ['mittel', 'normal'] },
  { id: 'high', label: 'Hoch', aliases: ['hoch'] },
  { id: 'xhigh', label: 'Sehr hoch', aliases: ['sehr-hoch', 'sehrhoch', 'very-high'] },
  { id: 'max', label: 'Max', aliases: ['maximum'] },
];
export const CHAT_HELP = 'Befehle: /model sol|astra · /effort low|medium|high|xhigh|max · /clear (neuer Chat)';
export const modelLabel = (id: ChatModel) => MODELS.find(m => m.id === id)?.label ?? id;
export const effortLabel = (id: ChatEffort) => EFFORTS.find(e => e.id === id)?.label ?? id;

const MODEL_KEY = 'recipeChat.model';
const EFFORT_KEY = 'recipeChat.effort';

function readSetting<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}
const writeSetting = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
};
export const readModel = () => readSetting(MODEL_KEY, MODELS.map(m => m.id), 'sol');
export const readEffort = () => readSetting(EFFORT_KEY, EFFORTS.map(e => e.id), 'medium');
export const saveModel = (m: ChatModel) => writeSetting(MODEL_KEY, m);
export const saveEffort = (e: ChatEffort) => writeSetting(EFFORT_KEY, e);

export function formatMeta(meta: ReplyMeta): string {
  const parts = [modelLabel(meta.model), effortLabel(meta.effort), `${meta.seconds.toLocaleString('de')} s`];
  if (meta.costUsd != null) {
    const cents = meta.costUsd * 100;
    parts.push(cents < 0.1 ? '< 0,1 ct' : `≈ ${cents.toLocaleString('de', { maximumFractionDigits: 1 })} ct`);
  }
  return parts.join(' · ');
}

/** The paragraph the model is reasoning about right now (summaries come as "**Titel**\n\nText"). */
export function lastParagraph(text: string): string {
  const parts = text.split(/\n\n+/).map(p => p.replace(/\*\*/g, '').trim()).filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  return last.length > 220 ? `…${last.slice(-220)}` : last;
}
