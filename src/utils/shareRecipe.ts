import { api } from '../api/client';
import type { Meal } from '../types/index.js';
import { showToast } from './toasts';

/**
 * Creates (or fetches) the recipe's public link and hands it over: the share dialog of the phone,
 * else the clipboard. The recipe view shows the link itself and can revoke it.
 */
export async function shareRecipe(meal: Meal): Promise<void> {
  try {
    const { url } = await api.post<{ token: string; url: string }>(`/api/meals/${meal.id}/share`);
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      await navigator.share({ title: meal.name, url }).catch(() => { /* closed without sharing */ });
      return;
    }
    await navigator.clipboard.writeText(url);
    showToast({ text: 'Link kopiert', detail: `Damit kann jeder „${meal.name}“ ansehen. Widerrufen kannst du ihn im Rezept unter „Teilen“.` }, 7000);
  } catch {
    showToast({ text: 'Der Link konnte nicht erstellt werden.' });
  }
}
