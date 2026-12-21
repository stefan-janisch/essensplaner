import { eachDayOfInterval, format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import type { MealPlan } from '../types/index.js';

/** The plan's days as YYYY-MM-DD; none for menu plans. */
export function planDates(plan: Pick<MealPlan, 'startDate' | 'endDate'> | null | undefined): string[] {
  if (!plan?.startDate || !plan.endDate) return [];
  return eachDayOfInterval({ start: parseISO(plan.startDate), end: parseISO(plan.endDate) }).map(d => format(d, 'yyyy-MM-dd'));
}

/** „22. bis 27. Dezember“, „28. Dezember bis 3. Januar“; with the year unless it is this one. */
export function formatDateRange(start: string, end: string, today: string): string {
  const a = parseISO(start), b = parseISO(end);
  const year = start.slice(0, 4) === today.slice(0, 4) || end.slice(0, 4) === today.slice(0, 4) ? '' : ` ${end.slice(0, 4)}`;
  const month = (d: Date) => format(d, 'MMMM', { locale: de });
  if (start === end) return `${format(a, 'd.')} ${month(a)}${year}`;
  if (start.slice(0, 7) === end.slice(0, 7)) return `${format(a, 'd.')} bis ${format(b, 'd.')} ${month(b)}${year}`;
  return `${format(a, 'd.')} ${month(a)} bis ${format(b, 'd.')} ${month(b)}${year}`;
}

/**
 * The plan to open by default: the running one (the latest started, if several overlap), else the
 * next one. Null when everything is over — then the list of plans is the better start.
 */
export function currentPlan(plans: MealPlan[], today: string): MealPlan | null {
  const dated = plans.filter(p => !p.archived && p.planType !== 'menu' && p.startDate && p.endDate);
  const running = dated.filter(p => p.startDate! <= today && today <= p.endDate!).sort((a, b) => b.startDate!.localeCompare(a.startDate!));
  const next = dated.filter(p => p.startDate! > today).sort((a, b) => a.startDate!.localeCompare(b.startDate!));
  return running[0] ?? next[0] ?? null;
}
