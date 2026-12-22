import {
  CalendarPlus, CalendarSync, CarFront, ClockAlert, CookingPot, Dumbbell, Leaf, Merge, PackageOpen, Refrigerator, SearchCheck, ShoppingBasket, WandSparkles,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/** 💬 Ready-made questions of the plan chat, grouped by what one wants to do. */

export type PlanPromptId =
  | 'shrink' | 'merge' | 'leftovers' | 'split' | 'mistakes' | 'effort' | 'freshness' | 'protein' | 'gaps' | 'replan' | 'draft' | 'prepare' | 'fridge';

export type PlanPrompt = {
  id: PlanPromptId;
  label: string;
  hint: string;
  icon: LucideIcon;
  /** Sent at once — unless it contains „…“: then it goes into the input field to be completed there. */
  text: string;
};

/** The gap to fill in: selected in the input field, so typing replaces it. */
export const PROMPT_GAP = '…';

/** What the hints and the choice of prompts depend on. */
export type PlanFacts = {
  isMenu: boolean;
  /** Nothing planned yet. */
  empty: boolean;
  /** Lines to buy, and those only one recipe needs. */
  lines: number;
  singleLines: number;
  openMeals: number;
  remarks: number;
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function planPrompts(f: PlanFacts): { title: string; prompts: PlanPrompt[] }[] {
  const draft: PlanPrompt = f.isMenu
    ? { id: 'draft', label: 'Menü entwerfen', hint: 'aus deinen Rezepten', icon: WandSparkles, text: `Entwirf mir das Menü aus meinen Rezepten. Mir ist wichtig: ${PROMPT_GAP}` }
    : { id: 'draft', label: 'Ganzen Plan entwerfen', hint: 'z. B. wenig Aufwand, einmal Fisch', icon: WandSparkles, text: `Entwirf mir den ganzen Plan aus meinen Rezepten. Mir ist wichtig: ${PROMPT_GAP}` };
  if (f.empty) return [{ title: 'Zum Start', prompts: [draft] }];

  const gaps: PlanPrompt = {
    id: 'gaps', label: 'Lücken füllen', hint: `${count(f.openMeals, 'Mahlzeit ist', 'Mahlzeiten sind')} noch offen`, icon: CalendarPlus,
    text: 'Fülle die offenen Mahlzeiten mit Rezepten von mir, die zum übrigen Einkauf passen.',
  };
  return [
    {
      title: 'Einkauf',
      prompts: [
        {
          id: 'shrink', label: 'Einkaufsliste verkleinern', icon: ShoppingBasket,
          hint: f.singleLines > 0 ? `${count(f.lines, 'Zutat', 'Zutaten')}, davon ${f.singleLines} nur für ein Rezept` : count(f.lines, 'Zutat', 'Zutaten'),
          text: 'Welche Rezepte könnte ich tauschen oder abändern, damit die Einkaufsliste kleiner wird? Zeig mir, was am meisten bringt.',
        },
        { id: 'merge', label: 'Ähnliches zusammenlegen', hint: 'z. B. drei Nudelsorten zu einer', icon: Merge, text: 'Lege auf der Einkaufsliste zusammen, was eigentlich dasselbe ist oder sich durch eine gemeinsame Zutat ersetzen lässt.' },
        { id: 'leftovers', label: 'Angebrochenes aufbrauchen', hint: 'was von Packungen übrig bleibt', icon: PackageOpen, text: 'Welche Packungen bleiben nach diesem Plan angebrochen, und wie kann ich die Reste im Plan aufbrauchen?' },
        { id: 'split', label: 'Einkauf aufteilen', hint: 'auf zwei Autos oder Personen', icon: CarFront, text: 'Teile die Einkaufsliste sinnvoll auf zwei Personen auf, die getrennt einkaufen.' },
      ],
    },
    {
      title: 'Plan prüfen',
      prompts: [
        {
          id: 'mistakes', label: 'Fehler finden', icon: SearchCheck,
          hint: f.remarks > 0 ? count(f.remarks, 'Auffälligkeit', 'Auffälligkeiten') : 'Portionen, Mengen, Widersprüche',
          text: 'Prüfe den Plan auf Fehler: Passen die Portionen zu den Personen, sind Mengen unplausibel, fehlt etwas?',
        },
        { id: 'effort', label: 'Ist das zu schaffen?', hint: 'Kochzeiten, Geräte, Vorarbeit', icon: ClockAlert, text: 'Ist der Plan so zu schaffen? Achte auf lange Kochzeiten, besondere Geräte und Vorarbeit am Vortag.' },
        { id: 'freshness', label: 'Hält alles so lange?', hint: 'wenn du nur einmal einkaufst', icon: Leaf, text: 'Ich kaufe nur einmal ein, vor dem ersten Tag. Was hält nicht bis zu dem Tag, an dem es gebraucht wird, und was mache ich damit?' },
        ...(f.isMenu ? [] : [{ id: 'protein' as const, label: 'Genug Protein?', hint: 'schwache Tage und passender Tausch', icon: Dumbbell, text: 'An welchen Tagen bekomme ich zu wenig Protein, und welches Gericht sollte ich dafür tauschen?' }]),
      ],
    },
    {
      title: 'Umbauen',
      prompts: [
        ...(f.openMeals > 0 ? [gaps] : []),
        ...(f.isMenu ? [] : [{ id: 'replan' as const, label: 'Umplanen', hint: 'z. B. zwei kommen einen Tag später', icon: CalendarSync, text: `Es hat sich etwas geändert: ${PROMPT_GAP} Passe den Plan daran an.` }]),
        draft,
      ],
    },
    {
      title: 'Kochen und Vorräte',
      prompts: [
        { id: 'prepare', label: 'Vorkochen', hint: 'was geht vorher, was erst am Tag', icon: CookingPot, text: 'Was kann ich vorher daheim vorbereiten, und wann mache ich was? Wie lange hält es, und wie wärme ich es auf?' },
        { id: 'fridge', label: 'Was noch da ist', hint: 'nicht kaufen und aufbrauchen', icon: Refrigerator, text: `Das ist noch da: ${PROMPT_GAP} Nimm es von der Einkaufsliste und baue den Plan so um, dass wir es aufbrauchen.` },
      ],
    },
  ];
}
