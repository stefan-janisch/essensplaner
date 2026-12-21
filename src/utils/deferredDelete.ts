import { dismissToast, showToast } from './toasts';

const UNDO_MS = 8000;

/** Deletions that are still waiting for their „Rückgängig“ time to pass. */
const pending = new Set<() => void>();

// Leaving the page (or locking the phone) ends the waiting: what looks deleted has to stay deleted.
const flush = () => [...pending].forEach(finish => finish());
window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

/**
 * Shows a toast with „Rückgängig“ and runs `commit` once it is gone, or `undo` when it was tapped.
 * `commit` may run while the page closes, so its request needs `keepalive`.
 */
export function deferWithUndo({ text, detail, commit, undo }: { text: string; detail?: string; commit: () => void; undo: () => void }) {
  const finish = () => {
    if (!pending.delete(finish)) return;
    window.clearTimeout(timer);
    dismissToast(toastId);
    commit();
  };
  const toastId = showToast({
    text,
    detail,
    action: {
      label: 'Rückgängig',
      onClick: () => {
        if (!pending.delete(finish)) return;
        window.clearTimeout(timer);
        undo();
      },
    },
  }, UNDO_MS);
  const timer = window.setTimeout(finish, UNDO_MS);
  pending.add(finish);
}
