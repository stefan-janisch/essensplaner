import type { RevisionSource } from '../types/index.js';

/**
 * Current recipe engine — keep in step with RECIPE_ENGINE_VERSION in server/recipeStyle.js
 * (scripts/test-recipe-quantities.js checks it). Recipes made with an older one get
 * „Auf vN umsteigen“ in the recipe view.
 */
export const RECIPE_ENGINE_VERSION = 5;

/** Short labels for the history list in the recipe form. */
export const REVISION_SOURCE_LABELS: Record<RevisionSource, string> = {
  baseline: 'Stand vor dem Verlauf',
  manual: 'Selbst angelegt',
  edit: 'Bearbeitet',
  'import-url': 'Import (Website)',
  'import-text': 'Import (Text)',
  'import-photo': 'Import (Foto)',
  'ai-generate': 'KI-Rezept',
  reparse: 'Neu geparst',
  restore: 'Wiederhergestellt',
  chat: 'Rezept-Chat',
  'protein-upgrade': 'Protein-Upgrade',
  variant: 'Kopie/Variante',
  wok: 'Wokplaner',
  restyle: 'Neu gegliedert (Stapel)',
  markers: 'Mengen-Marker (Skript)',
  reorder: 'Zutaten sortiert (Stapel)',
  normalize: 'Einheiten & Namen vereinheitlicht (Stapel)',
  upgrade: 'Überarbeitet (Stapel)',
  other: 'Sonstige Änderung',
};

/** True when a recipe was built by an older engine and can switch to the current one. */
export function hasOlderEngine(meal: { engineVersion?: number; isQuick?: boolean; category?: string }): boolean {
  return !meal.isQuick && meal.category !== 'wok' && meal.engineVersion != null && meal.engineVersion < RECIPE_ENGINE_VERSION;
}

/** What switching an older recipe to the current engine brings (recipe view hint). */
export function engineUpgradeText(from: number): string {
  if (from < 3) return 'gliedert in Arbeitsgänge, sortiert die Zutaten nach Verwendung und Komponenten, schreibt österreichisch und hebt Warnungen, Tipps und Vorlaufzeiten hervor';
  if (from < 4) return 'hebt Warnungen, Tipps und Vorlaufzeiten als Kästen hervor und gliedert die Zutaten nach Komponenten (Teig, Sauce …)';
  return 'gliedert die Zutaten nach Komponenten (Teig, Sauce …)';
}
