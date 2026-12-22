import { useSyncExternalStore } from 'react';
import type { PlanPromptId } from '../constants/planChatPrompts';

/** Is the plan chat open, and with which ready-made question was it opened (a button elsewhere)? */
type State = { open: boolean; promptId: PlanPromptId | null };

let state: State = { open: false, promptId: null };
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; listeners.forEach(l => l()); };

export const openPlanChat = (promptId: PlanPromptId | null = null) => set({ open: true, promptId });
export const closePlanChat = () => { if (state.open) set({ open: false, promptId: null }); };
/** The panel has taken the question. */
export const promptTaken = () => set({ ...state, promptId: null });

export const usePlanChatState = (): State => useSyncExternalStore(
  cb => { listeners.add(cb); return () => listeners.delete(cb); },
  () => state,
  () => state,
);
