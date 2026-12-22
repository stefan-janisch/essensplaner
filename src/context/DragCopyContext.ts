import { createContext } from 'react';

/**
 * True while a planned meal is dragged with ⌘ (Ctrl on Windows): dropping duplicates it, so the
 * original stays where it is instead of following the pointer. Set in PlanViewLayout.tsx.
 */
export const DragCopyContext = createContext(false);
