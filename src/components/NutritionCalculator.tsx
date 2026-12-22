import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Dumbbell, Footprints, HeartPulse, Moon, PiggyBank, Pill, Target, User } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { calculateNutrition, countSessionsFromWeek, getDayEnergy, getDayTargets, goalAdjustment } from '../utils/nutritionCalculator';
import { nextDateForWeekday, weekdayOf } from '../utils/activityModel';
import { kgPerMonth } from '../utils/weightProjection';
import { MICRO_REFERENCES, getMicroReference, normalizeSupplementedMicros } from '../utils/microReference';
import type { MicroKeyName } from '../utils/microReference';
import { DEFAULT_NUTRITION_PROFILE } from '../types/index.js';
import type { DayType, NutritionProfile } from '../types/index.js';
import { AppleHealthSettings } from './AppleHealthSettings';
import { CalorieBankSettings } from './CalorieBankSettings';
import { EnergyOverview } from './EnergyOverview';
import { Choice, NumberField, SettingFold } from './SettingsParts';

const ACTIVITY: { value: NutritionProfile['activityLevel']; label: string; detail: string }[] = [
  { value: 'sedentary', label: 'Sitzend', detail: 'Büroarbeit' },
  { value: 'lightly_active', label: 'Leicht aktiv', detail: '1–2× Sport pro Woche' },
  { value: 'moderate', label: 'Aktiv', detail: '3–5× Sport pro Woche' },
  { value: 'very_active', label: 'Sehr aktiv', detail: '6–7× Sport pro Woche' },
];
const INTENSITIES: { value: NutritionProfile['strengthIntensity']; label: string }[] = [
  { value: 'light', label: 'Leicht' }, { value: 'moderate', label: 'Mittel' }, { value: 'intense', label: 'Intensiv' },
];
const GOALS: { value: NutritionProfile['goal']; label: string }[] = [
  { value: 'cut', label: 'Abnehmen' }, { value: 'maintain', label: 'Halten' }, { value: 'bulk', label: 'Aufbauen' },
];
const DAYS = [['mon', 'Mo', 'Montag'], ['tue', 'Di', 'Dienstag'], ['wed', 'Mi', 'Mittwoch'], ['thu', 'Do', 'Donnerstag'], ['fri', 'Fr', 'Freitag'], ['sat', 'Sa', 'Samstag'], ['sun', 'So', 'Sonntag']] as const;
const DAY_TYPES: Record<DayType, { label: string; icon: LucideIcon; next: DayType }> = {
  strength: { label: 'Kraft', icon: Dumbbell, next: 'cardio' },
  cardio: { label: 'Ausdauer', icon: Footprints, next: 'rest' },
  rest: { label: 'Ruhe', icon: Moon, next: 'strength' },
};
const SAVE_DELAY_MS = 800;

const fmt = (n: number) => Math.round(n).toLocaleString('de-DE');
const signed = (n: number) => `${n > 0 ? '+' : '−'} ${fmt(Math.abs(n))}`;
const oneDecimal = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

type Section = 'goal' | 'body' | 'training' | 'health' | 'bank' | 'micros';

/** Nutrition calculator (#rechner): today's target first, then the week, then what it is made of. */
export function NutritionCalculator({ onBack }: { onBack: () => void }) {
  const { nutritionProfile, setNutritionProfile, activity, today, sport, flexibleSportEnabled, setFlexibleSportEnabled, calorieBank, calorieBankSettings, healthEnabled } = useMealPlan();
  const [profile, setProfile] = useState<NutritionProfile>(nutritionProfile ?? { ...DEFAULT_NUTRITION_PROFILE });
  const [open, setOpen] = useState<Section | null>(nutritionProfile ? 'goal' : 'body');
  const calc = useMemo(() => calculateNutrition(profile, sport), [profile, sport]);

  // Saved shortly after the last change — or at once when the page is left before that. Looking at
  // the page saves nothing: without a profile the manual targets stay in charge.
  const unsaved = useRef<NutritionProfile | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const save = useCallback(() => {
    clearTimeout(timer.current);
    if (unsaved.current) setNutritionProfile(unsaved.current);
    unsaved.current = null;
  }, [setNutritionProfile]);
  useEffect(() => {
    window.addEventListener('pagehide', save);
    return () => { window.removeEventListener('pagehide', save); save(); };
  }, [save]);
  const update = <K extends keyof NutritionProfile>(key: K, value: NutritionProfile[K]) => {
    const next = { ...profile, [key]: value };
    setProfile(next);
    unsaved.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(save, SAVE_DELAY_MS);
  };

  const week = DAYS.map(([key, short, long]) => {
    const date = nextDateForWeekday(today, key);
    const normal = getDayTargets(profile, date, activity, sport);
    return { key, short, long, type: profile.weekDayTypes[key], targets: calorieBank ? calorieBank.adjust(date, normal) : normal, tdee: getDayEnergy(profile, date, activity, sport).tdee };
  });
  const average = (value: (d: typeof week[number]) => number) => week.reduce((sum, d) => sum + value(d), 0) / week.length;

  const delta = goalAdjustment(profile);
  const goalLabel = GOALS.find(g => g.value === profile.goal)!.label;
  const activityLevel = ACTIVITY.find(a => a.value === profile.activityLevel)!;
  const sessions = countSessionsFromWeek(profile.weekDayTypes);
  const microRefs = getMicroReference(profile);
  const supplements = normalizeSupplementedMicros(profile.supplementedMicros);
  // Normalizing also migrates keys from older profiles (e.g. 'vitaminDIu') on the next save.
  const toggleSupplement = (key: MicroKeyName) =>
    update('supplementedMicros', supplements.includes(key) ? supplements.filter(k => k !== key) : [...supplements, key]);

  const fold = (id: Section) => ({ open: open === id, onToggle: () => setOpen(o => (o === id ? null : id)) });

  return (
    <main className="set-page">
      <div className="set-head">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Zurück" title="Zurück"><ArrowLeft size={20} aria-hidden /></button>
        <h2 className="page-title">Ernährungsrechner</h2>
      </div>
      {!nutritionProfile && (
        <p className="set-note">Das sind noch Beispielwerte. Sobald du etwas änderst, gilt das berechnete Ziel statt deiner festen Werte.</p>
      )}

      <EnergyOverview profile={profile} today={today} activity={activity} sport={sport} calorieBank={calorieBank} />

      <section className="set-group">
        <h3>Deine Woche</h3>
        <div className="set-card">
          <div className="calc-week">
            {week.map(({ key, short, long, type, targets }) => {
              const { label, icon: Icon, next } = DAY_TYPES[type];
              const cls = `calc-day is-${type}${key === weekdayOf(today) ? ' is-today' : ''}`;
              const values = <span className="calc-day-values"><b>{fmt(targets.kcal)}</b> {targets.protein} g P</span>;
              return flexibleSportEnabled
                ? <div key={key} className={cls}><strong>{short}</strong>{values}</div>
                : (
                  <button key={key} type="button" className={cls} onClick={() => update('weekDayTypes', { ...profile.weekDayTypes, [key]: next })}
                    aria-label={`${long}: ${label}, ${fmt(targets.kcal)} kcal. Wechseln zu ${DAY_TYPES[next].label}`} title={`Wechseln zu ${DAY_TYPES[next].label}`}>
                    <strong>{short}</strong>
                    <span className="calc-day-icon"><Icon size={19} aria-hidden /></span>
                    <span className="calc-day-type">{label}</span>
                    {values}
                  </button>
                );
            })}
          </div>
          {!flexibleSportEnabled && (
            <p className="calc-week-key">
              {Object.values(DAY_TYPES).map(({ label, icon: Icon }) => <span key={label}><Icon size={15} aria-hidden />{label}</span>)}
            </p>
          )}
          <p className="calc-week-average">
            Im Schnitt <b>{fmt(average(d => d.targets.kcal))} kcal</b> mit {fmt(average(d => d.targets.protein))} g Protein, {fmt(average(d => d.targets.carbs))} g Kohlenhydraten
            und {fmt(average(d => d.targets.fat))} g Fett. Dein Verbrauch liegt bei {fmt(average(d => d.tdee))} kcal.
            {!flexibleSportEnabled && ' Ein Tipp auf einen Tag wechselt zwischen Kraft, Ausdauer und Ruhe.'}
          </p>
        </div>
      </section>

      <section className="set-group">
        <h3>Deine Angaben</h3>
        <div className="calc-folds">
          <div className="set-card">
            <SettingFold icon={Target} label="Ziel" detail={delta ? `${goalLabel}, ${signed(delta)} kcal am Tag` : goalLabel} {...fold('goal')}>
              <Choice label="Ziel" hideLabel value={profile.goal} options={GOALS} onChange={v => update('goal', v)} />
              {delta !== 0 && (
                <label className="set-range">
                  <span><span>Tempo</span><b>{signed(delta)} kcal am Tag</b></span>
                  <input type="range" min="0" max="100" value={profile.aggressiveness} onChange={e => update('aggressiveness', parseInt(e.target.value))} />
                  <small><span>gemütlich</span><span>rund {oneDecimal(Math.abs(kgPerMonth(delta)))} kg im Monat</span><span>zügig</span></small>
                </label>
              )}
            </SettingFold>
            <SettingFold icon={User} label="Körper" detail={`${profile.age} Jahre, ${profile.heightCm} cm, ${profile.weightKg.toLocaleString('de-DE')} kg`} {...fold('body')}>
              <div className="set-fields">
                <NumberField label="Alter" unit="Jahre" min={10} max={120} value={profile.age} onChange={n => update('age', Math.round(n))} />
                <NumberField label="Größe" unit="cm" min={100} max={250} value={profile.heightCm} onChange={n => update('heightCm', n)} />
                <NumberField label="Gewicht" unit="kg" min={30} max={300} value={profile.weightKg} onChange={n => update('weightKg', n)} />
                <NumberField label="Körperfett" unit="%" min={3} max={60} value={profile.bodyFatPercent}
                  onChange={n => update('bodyFatPercent', n)} onClear={() => update('bodyFatPercent', undefined)} />
              </div>
              <Choice label="Geschlecht" hideLabel value={profile.gender} options={[{ value: 'm', label: 'Männlich' }, { value: 'f', label: 'Weiblich' }]} onChange={v => update('gender', v)} />
              <p className="set-hint">
                Grundumsatz {fmt(calc.bmr)} kcal nach {profile.bodyFatPercent ? 'Katch-McArdle.' : 'Harris-Benedict. Mit Körperfett wird er genauer.'}
              </p>
            </SettingFold>
            <SettingFold icon={Dumbbell} label="Alltag und Training"
              detail={`${activityLevel.label}, ${flexibleSportEnabled ? 'Training im Plan eintragen' : `${sessions.strength}× Kraft, ${sessions.cardio}× Ausdauer`}`} {...fold('training')}>
              <label className="set-field">
                <span>Alltag</span>
                <select className="input" value={profile.activityLevel} onChange={e => update('activityLevel', e.target.value as NutritionProfile['activityLevel'])}>
                  {ACTIVITY.map(a => <option key={a.value} value={a.value}>{a.label} ({a.detail})</option>)}
                </select>
              </label>
              <Choice label="Training" value={flexibleSportEnabled ? 'flexible' : 'fixed'} options={[{ value: 'fixed', label: 'Feste Tage' }, { value: 'flexible', label: 'Flexibel im Plan' }]}
                onChange={v => { if ((v === 'flexible') !== flexibleSportEnabled) setFlexibleSportEnabled(v === 'flexible'); }} />
              {flexibleSportEnabled ? (
                <p className="set-hint">
                  Trag jedes Training im Wochenplan neben dem Datum ein, es zählt genau an diesem Tag. Wähle beim Alltag
                  deshalb nur deine Bewegung ohne Sport, sonst zählt er doppelt.
                </p>
              ) : (
                <>
                  <Choice label="Kraft" value={profile.strengthIntensity} options={INTENSITIES} onChange={v => update('strengthIntensity', v)} />
                  <Choice label="Ausdauer" value={profile.cardioIntensity} options={INTENSITIES} onChange={v => update('cardioIntensity', v)} />
                  <p className="set-hint">Die Trainingstage stellst du oben in der Woche ein.</p>
                </>
              )}
            </SettingFold>
          </div>
          <div className="set-card">
            <SettingFold icon={HeartPulse} label="Apple Health" detail={healthEnabled ? <HealthSummary /> : 'Aus'} {...fold('health')}>
              <AppleHealthSettings profile={profile} />
            </SettingFold>
            <SettingFold icon={PiggyBank} label={profile.goal === 'bulk' ? 'Fehlende Kalorien nachholen' : 'Cheat-Days ausgleichen'}
              detail={calorieBankSettings.enabled ? `Über ${calorieBankSettings.spreadDays} Tage, höchstens ${calorieBankSettings.maxPerDay} kcal am Tag` : 'Aus'} {...fold('bank')}>
              <CalorieBankSettings />
            </SettingFold>
            <SettingFold icon={Pill} label="Wasser, Ballaststoffe, Mikronährstoffe"
              detail={`${oneDecimal(calc.waterL)} l, ${calc.fiberG} g${supplements.length > 0 ? `, ${supplements.length} als Supplement` : ''}`} {...fold('micros')}>
              <p className="set-hint">Tippe an, was du als Supplement nimmst. Es zählt dann im Tages-Score und im Bericht nie als Mangel.</p>
              <div className="calc-micros">
                {MICRO_REFERENCES.map(({ key, label, unit }) => {
                  const on = supplements.includes(key);
                  return (
                    <button key={key} type="button" aria-pressed={on} onClick={() => toggleSupplement(key)}>
                      {label} <b>{on ? 'Supplement' : `${microRefs[key].toLocaleString('de-DE')} ${unit}`}</b>
                    </button>
                  );
                })}
              </div>
            </SettingFold>
          </div>
        </div>
      </section>
    </main>
  );
}

function HealthSummary() {
  const { healthActiveFactor, activityLastReceivedAt } = useMealPlan();
  const last = activityLastReceivedAt ? new Date(activityLastReceivedAt) : null;
  const when = last && (last.toDateString() === new Date().toDateString()
    ? `heute ${last.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}`
    : last.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' }));
  return <>An, {Math.round(healthActiveFactor * 100)} % angerechnet, {when ? `zuletzt ${when}` : 'noch keine Daten'}</>;
}
