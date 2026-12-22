import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { calculateNutrition, getDayEnergy, getDayTargets } from '../utils/nutritionCalculator';
import { TEF, weekdayOf } from '../utils/activityModel';
import type { ActivityModel } from '../utils/activityModel';
import type { CalorieBank } from '../utils/calorieBank';
import { trainingLabel, trainingsForDate } from '../utils/sportModel';
import type { SportModel } from '../utils/sportModel';
import type { DayType, NutritionProfile } from '../types/index.js';
import { MacroBar } from './SettingsParts';

const DAY_TYPE_NAMES: Record<DayType, string> = { strength: 'Krafttag', cardio: 'Ausdauertag', rest: 'Ruhetag' };
const GOAL_NAMES = { bulk: 'Aufbauen', maintain: 'Halten', cut: 'Abnehmen' } as const;

const fmt = (n: number) => Math.round(n).toLocaleString('de-DE');
const signed = (n: number) => n === 0 ? '± 0' : `${n > 0 ? '+' : '−'} ${fmt(Math.abs(n))}`;

type Row = { label: string; value: string; hint?: string };

/**
 * Head of the calculator: today's target and the short calculation behind it, below (folded) which
 * rule applies to which days. Read-only — it explains the methods in nutritionCalculator.ts.
 */
export function EnergyOverview({ profile, today, activity, sport, calorieBank }: {
  profile: NutritionProfile;
  today: string;
  activity: ActivityModel | null;
  sport: SportModel | null;
  calorieBank: CalorieBank | null;
}) {
  const calc = calculateNutrition(profile, sport);
  const energy = getDayEnergy(profile, today, activity, sport);
  const normal = getDayTargets(profile, today, activity, sport);
  const targets = calorieBank ? calorieBank.adjust(today, normal) : normal;
  const bankCorrection = targets.kcal - normal.kcal;
  const bankDetail = calorieBank?.detailFor(today);
  const flexible = !!sport;
  const weekday = format(parseISO(today), 'EEEE', { locale: de });

  const rows: Row[] = [];
  if (energy.source === 'actual' || energy.source === 'weekday') {
    const base = Math.round(calc.bmr * (1 + TEF));
    rows.push({ label: 'Grundumsatz und Verdauung', value: fmt(base) });
    rows.push({
      label: energy.source === 'actual' ? 'Bewegung, gemessen' : `Bewegung, Ø deiner ${weekday}e`,
      value: signed(energy.tdee - base),
      hint: `${fmt(energy.activeKcal ?? 0)} kcal × ${Math.round((activity?.factor ?? 1) * 100)} %${energy.samples ? `, ${energy.samples} Messtage` : ''}`,
    });
  } else if (energy.source === 'training') {
    const todays = sport ? trainingsForDate(sport, today) : [];
    rows.push({ label: 'Grundumsatz und Alltag', value: fmt(calc.tdee) });
    rows.push({
      label: 'Training heute',
      value: signed(energy.trainingKcal ?? 0),
      hint: todays.length > 0 ? todays.map(trainingLabel).join(', ') : 'nichts eingetragen',
    });
  } else {
    const dayType = profile.weekDayTypes[weekdayOf(today)];
    rows.push({ label: 'Grundumsatz, Alltag und Training', value: fmt(calc.tdee), hint: 'Trainings der Woche auf alle Tage verteilt' });
    rows.push({ label: DAY_TYPE_NAMES[dayType], value: signed(energy.tdee - calc.tdee) });
  }
  rows.push({ label: GOAL_NAMES[profile.goal], value: signed(energy.targetKcal - energy.tdee) });
  if (bankCorrection !== 0) {
    rows.push({
      label: 'Ausgleich Cheat-Day',
      value: signed(bankCorrection),
      hint: bankDetail?.limited
        ? `begrenzt durch die Untergrenze${bankDetail.floorKcal ? ` von ${fmt(bankDetail.floorKcal)} kcal` : ''}, ${fmt(bankDetail.planned - bankDetail.applied)} kcal bleiben offen`
        : undefined,
    });
  }

  const planned = 'Grundbedarf plus die im Plan eingetragenen Trainings';
  const rules = activity
    ? [
      { when: 'Vergangene Tage mit Messung', how: flexible ? 'gemessene Bewegung, das Training steckt schon drin' : 'gemessene Bewegung' },
      { when: 'Heute und kommende Tage', how: flexible ? planned : 'Ø dieses Wochentags aus Apple Health (ab 2 Messtagen), sonst nach Trainingstag' },
    ]
    : [{ when: 'Jeder Tag', how: flexible ? planned : 'Grundbedarf mit den Trainings der Woche, an Ruhetagen 10 % weniger, an Ausdauertagen 5 % mehr' }];

  return (
    <section className="target-card" aria-label="Dein Ziel heute">
      <div className="target-main">
        <span className="target-caption">Heute, {weekday}</span>
        <span className="target-kcal">{fmt(targets.kcal)} <small>kcal</small></span>
        <MacroBar protein={targets.protein} carbs={targets.carbs} fat={targets.fat} />
      </div>
      <div className="target-sum">
        {rows.map(r => (
          <div key={r.label}>
            <span>{r.label}{r.hint && <small>{r.hint}</small>}</span>
            <b>{r.value}</b>
          </div>
        ))}
        <details className="set-details">
          <summary>Welcher Tag wird wie gerechnet?</summary>
          <ul>{rules.map(r => <li key={r.when}><b>{r.when}:</b> {r.how}.</li>)}</ul>
        </details>
      </div>
    </section>
  );
}
