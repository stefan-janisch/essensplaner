import { useSyncExternalStore } from 'react';
import { startAlarm, stopAlarm, unlockAlarm } from './alarmSound';

/**
 * Kitchen timers started from the time chips of a recipe (RecipeText.tsx), shown in the floating
 * dock (TimerDock.tsx). They live outside React, so closing the recipe or changing the view does
 * not stop them, and in sessionStorage as end times, so a reload of the tab does not either.
 * The alarm needs the page to be alive: a phone that suspends the tab rings only when it is
 * opened again.
 */

export interface KitchenTimer {
  id: string;
  recipe: string;
  /** „Schritt 6“, empty outside the numbered steps. */
  step: string;
  /** The time as written („ca. 25–30 Min.“). */
  label: string;
  endsAt: number;
  /** Finished and not confirmed yet. */
  ringing: boolean;
}

interface Snapshot { timers: KitchenTimer[]; now: number; openDock: boolean }

const STORAGE_KEY = 'essensplaner.timers';
/** Finished longer ago than this (tab restored the next day): dropped without an alarm. */
const STALE_MS = 2 * 3600_000;
const RING_EVERY_MS = 2500;
const RING_MAX_MS = 60_000;
/** setTimeout fires at once beyond this; timers are ≤ 24 h, so this only guards bad storage. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

const listeners = new Set<() => void>();
let snapshot: Snapshot = { timers: load(), now: Date.now(), openDock: false };
let tick: ReturnType<typeof setInterval> | undefined;
let finishTimeout: ReturnType<typeof setTimeout> | undefined;
let ringInterval: ReturnType<typeof setInterval> | undefined;
let ringingSince = 0;

function load(): KitchenTimer[] {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((t): t is KitchenTimer => !!t && typeof t.id === 'string' && typeof t.recipe === 'string'
      && typeof t.step === 'string' && typeof t.label === 'string' && Number.isFinite(t.endsAt)
      && t.endsAt > Date.now() - STALE_MS).map(t => ({ ...t, ringing: !!t.ringing }));
  } catch {
    return [];
  }
}

function set(next: Partial<Snapshot>) {
  const timersChanged = !!next.timers;
  snapshot = { ...snapshot, now: Date.now(), ...next };
  if (timersChanged) {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot.timers)); } catch { /* private mode */ }
    schedule();
  }
  listeners.forEach(l => l());
}

/** One-shot timeout for the next alarm (browsers throttle intervals of hidden tabs to 1/min). */
function schedule() {
  clearTimeout(finishTimeout);
  const running = snapshot.timers.filter(t => !t.ringing);
  if (running.length) {
    const next = Math.min(...running.map(t => t.endsAt));
    finishTimeout = setTimeout(finishDue, Math.min(MAX_TIMEOUT_MS, Math.max(0, next - Date.now())));
  }
  if (running.length && !tick) tick = setInterval(finishDue, 1000);
  if (!running.length && tick) { clearInterval(tick); tick = undefined; }

  const ringing = snapshot.timers.some(t => t.ringing);
  if (!ringing && ringInterval) stopRinging();
}

function finishDue() {
  const now = Date.now();
  if (!snapshot.timers.some(t => !t.ringing && t.endsAt <= now)) return set({});
  set({ timers: snapshot.timers.map(t => (t.ringing || t.endsAt > now ? t : { ...t, ringing: true })), openDock: true });
  startRinging();
}

function startRinging() {
  ringingSince = Date.now();
  signal();
  if (!ringInterval) {
    ringInterval = setInterval(() => {
      if (Date.now() - ringingSince > RING_MAX_MS) stopRinging();
      else signal();
    }, RING_EVERY_MS);
  }
}

/** Sound (looping until stopped) plus vibration (Android; iPhones ignore it). */
function signal() {
  startAlarm();
  navigator.vibrate?.([250, 120, 250, 120, 400]);
}

function stopRinging() {
  clearInterval(ringInterval);
  ringInterval = undefined;
  stopAlarm();
}

export function startTimer(timer: Pick<KitchenTimer, 'id' | 'recipe' | 'step' | 'label'>, seconds: number) {
  unlockAlarm();
  const entry: KitchenTimer = { ...timer, endsAt: Date.now() + seconds * 1000, ringing: false };
  set({ timers: [...snapshot.timers.filter(t => t.id !== timer.id), entry] });
}

/** One more minute — from now on when it has already finished. */
export function addMinute(id: string) {
  unlockAlarm();
  set({
    timers: snapshot.timers.map(t => (t.id === id
      ? { ...t, endsAt: Math.max(t.endsAt, Date.now()) + 60_000, ringing: false }
      : t)),
  });
}

export function stopTimer(id: string) {
  set({ timers: snapshot.timers.filter(t => t.id !== id) });
}

export function setDockOpen(openDock: boolean) {
  set({ openDock });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Timers restored after a reload start counting with the first view that shows them.
  if (listeners.size === 1 && snapshot.timers.length) {
    schedule();
    // After a reload the page may not play sound before the first tap. „click“, not „pointerdown“:
    // touching the screen alone unlocks nothing. Cheap once unlocked, so it just stays.
    document.addEventListener('click', unlockAlarm, true);
    if (snapshot.timers.some(t => t.ringing) && !ringInterval) startRinging();
  }
  return () => { listeners.delete(listener); };
}

const getSnapshot = () => snapshot;
export const useKitchenTimers = () => useSyncExternalStore(subscribe, getSnapshot);

/** Seconds left of one timer; 0 = finished, null = not set. Re-renders only when it changes. */
export function useTimerSeconds(id: string): number | null {
  return useSyncExternalStore(subscribe, () => {
    const t = snapshot.timers.find(x => x.id === id);
    return t ? secondsLeft(t, snapshot.now) : null;
  });
}

export const secondsLeft = (t: KitchenTimer, now: number) => (t.ringing ? 0 : Math.max(0, Math.ceil((t.endsAt - now) / 1000)));

/** 4:05, 1:02:09 */
export function formatCountdown(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
