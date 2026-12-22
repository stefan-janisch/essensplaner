import { useState, useMemo } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import type { Meal, NutritionInfo, MicroNutrients } from '../types/index.js';
import { getNutrientColor, COLOR_MARK, calculateOptimalMultiplier, getPerMealTargets } from '../utils/nutritionColors';
import { MICRO_REFERENCES, getMicroReference } from '../utils/microReference';
import { formatValue } from '../utils/displayFormat';
import { formatPortionWeight, PORTION_WEIGHT_TITLE } from '../utils/portionWeight';
import { ScoreInfo } from './ScoreInfo';

type FullNutrition = NutritionInfo & Partial<MicroNutrients>;

interface NutritionTableProps {
  meal: Meal;
  /** Plan day the recipe is viewed for — its targets set the per-meal reference; else today's. */
  date?: string;
  onApplyRecommendation?: (multiplier: number) => void;
}

const DISPLAY_KEYS: { key: keyof NutritionInfo; label: string; unit: string }[] = [
  { key: 'kcal', label: 'Kalorien', unit: 'kcal' },
  { key: 'protein', label: 'Protein', unit: 'g' },
  { key: 'carbs', label: 'Kohlenhydrate', unit: 'g' },
  { key: 'fat', label: 'Fett', unit: 'g' },
  { key: 'fiber', label: 'Ballaststoffe', unit: 'g' },
  { key: 'sugar', label: 'Zugesetzter Zucker', unit: 'g' },
];

export function NutritionTable({ meal, date, onApplyRecommendation }: NutritionTableProps) {
  const { targetsForDate, todayTargets, mealsPerDay, nutritionProfile, estimateNutrition, estimatingMealIds } = useMealPlan();
  // Straight from the meal: after an edit the background re-estimate replaces both values, and
  // the open recipe view follows (a local copy used to keep showing the old ones).
  const nutrition: FullNutrition | null = meal.nutritionPerServing ?? null;
  const portionWeight = meal.portionWeight;
  const [manualLoading, setManualLoading] = useState(false);
  const loading = manualLoading || estimatingMealIds.has(meal.id);
  const [error, setError] = useState<string | null>(null);
  const [portionScale, setPortionScale] = useState(100); // percentage: 50-200
  const [showMicros, setShowMicros] = useState(false);

  const targets = date ? targetsForDate(date) : todayTargets;
  const mpd = mealsPerDay || 3;
  const perMealTargets = getPerMealTargets(targets, mpd);
  // Daily DGE reference per micronutrient (gender-aware) → divided by meals/day for a per-meal target.
  const microRefs = useMemo(() => getMicroReference(nutritionProfile), [nutritionProfile]);

  const scaled = useMemo(() => {
    if (!nutrition) return null;
    const s = portionScale / 100;
    return Object.fromEntries(
      DISPLAY_KEYS.map(({ key }) => [key, Math.round(nutrition[key] * s)])
    ) as Record<keyof NutritionInfo, number>;
  }, [nutrition, portionScale]);

  // Tags the estimate adds are saved by the server and land in state with the result.
  const handleEstimate = async () => {
    setManualLoading(true);
    setError(null);
    try {
      await estimateNutrition(meal.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fehler beim Schätzen der Nährwerte');
    } finally {
      setManualLoading(false);
    }
  };

  if (loading) {
    return (
      <section className="nutrition-section">
        <h3>Nährwerte</h3>
        <p className="nutrition-hint" role="status">Nährwerte und Portionsgewicht werden geschätzt …</p>
      </section>
    );
  }
  if (error || !nutrition || !scaled) {
    return (
      <section className="nutrition-section">
        <h3>Nährwerte</h3>
        {error && <p className="nutrition-hint is-error" role="alert">{error}</p>}
        <button type="button" className="btn btn-outline" onClick={handleEstimate}>{error ? 'Erneut versuchen' : 'Nährwerte schätzen'}</button>
      </section>
    );
  }

  const factor = portionScale / 100;
  const weight = formatPortionWeight({ portionWeight }, factor);
  const best = calculateOptimalMultiplier(nutrition, perMealTargets);
  const micros = MICRO_REFERENCES.filter(m => nutrition[m.key] != null);

  return (
    <section className="nutrition-section">
      <div className="recipe-list-head">
        <h3>Nährwerte</h3>
        <ScoreInfo meal={meal} />
      </div>

      <div className="nutrition-portion">
        <strong>{factor === 1 ? 'Eine Portion' : `${formatValue(factor)} Portionen`}{weight && <span title={PORTION_WEIGHT_TITLE}>, {weight}</span>}</strong>
        <input type="range" min="50" max="200" step="5" value={portionScale} aria-label="Portionsgröße"
          aria-valuetext={`${formatValue(factor)} Portionen`} onChange={e => setPortionScale(parseInt(e.target.value))} />
      </div>
      {Math.abs(best - 1) > 0.05 && (
        <p className="nutrition-hint">
          Für dich passen {formatValue(best)} Portionen ({formatValue(nutrition.kcal * best)} kcal).{' '}
          <button type="button" className="link-btn" onClick={() => {
            setPortionScale(Math.max(50, Math.min(200, Math.round(best * 20) * 5)));
            onApplyRecommendation?.(best);
          }}>Übernehmen</button>
        </p>
      )}

      <table className="nutrition-table">
        <thead><tr><th scope="col">Nährwert</th><th scope="col">Menge</th><th scope="col" colSpan={2}>Anteil am Ziel einer Mahlzeit</th></tr></thead>
        <tbody>
          {DISPLAY_KEYS.map(({ key, label, unit }) => {
            const target = perMealTargets[key];
            const percent = target > 0 ? Math.round((scaled[key] / target) * 100) : 0;
            return (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td>{formatValue(scaled[key])} {unit}</td>
                <td className="nutrition-bar">
                  <span className="nutrition-bar-track" aria-hidden>
                    <span className="nutrition-bar-fill" style={{ width: `${Math.min(percent, 200) / 2}%`, backgroundColor: COLOR_MARK[getNutrientColor(percent, key)] }} />
                  </span>
                </td>
                <td>{percent} %</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="nutrition-hint">Geschätzt. Der Strich in der Mitte ist dein Ziel für eine von {mpd} Mahlzeiten am Tag.</p>

      <button type="button" className="link-btn" aria-expanded={showMicros} onClick={() => setShowMicros(v => !v)}>
        Vitamine und Spurenelemente {showMicros ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
      </button>
      {showMicros && (micros.length === 0 ? (
        <p className="nutrition-hint">Für dieses Rezept gibt es noch keine Werte. Sie kommen bei der nächsten Schätzung dazu.</p>
      ) : (
        <ul className="nutrition-micro-grid">
          {micros.map(m => {
            const value = nutrition[m.key]! * factor;
            const perMealRef = microRefs[m.key] / mpd;
            const percent = perMealRef > 0 ? Math.round((value / perMealRef) * 100) : 0;
            return (
              <li key={m.key} title={`Tagesbedarf etwa ${formatValue(microRefs[m.key])} ${m.unit}`}>
                <span className={`score-dot is-${getNutrientColor(percent, 'protein') /* all micros: more is better */}`} aria-hidden />
                <span>{m.label}</span>
                <span>{formatValue(value)} {m.unit}<small>{percent} %</small></span>
              </li>
            );
          })}
        </ul>
      ))}
    </section>
  );
}
