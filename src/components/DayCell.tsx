import { useState, useEffect, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { Check, X } from 'lucide-react';
import { useIsMobile } from '../hooks/useIsMobile';
import { useMealPlan } from '../context/MealPlanContext';
import { useDayScore } from '../hooks/useDayScore';
import type { calculateDayScore, DayScore, DayScoreComponent } from '../utils/dayScore';
import { COLOR_MARK, scoreTone } from '../utils/nutritionColors';
import type { NutrientColor } from '../utils/nutritionColors';
import type { DayState } from '../utils/dayStatus';
import { ModalPortal } from './Modal';
import { DayPersonsBadge } from './DayPersonsBadge';
import { CoffeeChip } from './CoffeeChip';
import { TrainingChip } from './TrainingChip';
import { ProteinGapSuggestions } from './ProteinGapSuggestions';
import { DayPortionOptimizer } from './DayPortionOptimizer';
import type { NutritionTargets } from '../types/index.js';

/** Status colour as text (tokens with light/dark variants in index.css). */
const textClass = (color: NutrientColor) => `day-score-text-${color}`;

/** K / P: how much of the day's calorie and protein target the plan covers, as two bars. */
function DayBar({ letter, name, component, state }: {
  letter: string;
  name: string;
  component?: DayScoreComponent;
  state: DayState;
}) {
  const percent = component?.percent ?? 0;
  // Grey until the day is finished: a day with one meal is not „bad“, just not planned yet.
  const tone = state !== 'done' || !component ? '' : component.color === 'green' ? ' is-good' : ' is-off';
  return (
    <span className={`day-bar${tone}`}>
      <span aria-hidden>{letter}</span>
      <span className="visually-hidden">{name}</span>
      <span className="day-bar-track"><span style={{ width: `${Math.min(100, percent)}%` }} /></span>
      <span className="day-bar-value">{percent} %</span>
    </span>
  );
}

/** The score of a finished day as a ring, filled as far as the score; opens the details like the bars. */
function DayScoreRing({ day, date, onClick }: { day: DayScore; date: string; onClick: (e: React.MouseEvent<HTMLElement>) => void }) {
  const label = `Tages-Score ${day.score} von 100 – Details anzeigen`;
  return (
    <button type="button" className="day-score" data-day-trigger={date} title={label} aria-label={label} onClick={onClick}>
      <svg viewBox="0 0 44 44" aria-hidden>
        <circle className="day-score-track" cx="22" cy="22" r="19.5" />
        {day.score > 0 && (
          <circle className="day-score-arc" cx="22" cy="22" r="19.5" pathLength={100} strokeDasharray={`${day.score} 100`} style={{ stroke: COLOR_MARK[day.color] }} />
        )}
      </svg>
      <strong className={textClass(day.color)}>{day.score}</strong>
    </button>
  );
}

/** Per-component breakdown of a day score (also used in the plan score popup). */
export function DayScoreBreakdown({ day }: { day: DayScore }) {
  return (
    <div className="day-nutrition-rows">
      {day.components.map(c => (
        <div key={c.key} className="day-nutrition-row" title={`${c.points.toFixed(1).replace('.', ',')} / ${c.maxPoints.toFixed(0)} Punkte`}>
          <span className={`day-nutrition-dot-mini is-${c.color}`} />
          <span className="day-nutrition-label">{c.label}</span>
          <span className="day-nutrition-values">{c.key === 'micros' ? 'der Referenz' : `${c.actual} / ${c.target}`}</span>
          <span className={`day-nutrition-pct ${textClass(c.color)}`}>{c.percent} %</span>
        </div>
      ))}
      {day.penalty > 0 && (
        <div className="day-nutrition-row" title="1,5 Punkte je Prozentpunkt über 110 % des Kalorienziels — zusätzlich zu den verlorenen kcal-Punkten">
          <span className="day-nutrition-dot-mini is-red" />
          <span className="day-nutrition-label">Kalorienüberschuss</span>
          <span className="day-nutrition-values">Abzug</span>
          <span className={`day-nutrition-pct ${textClass('red')}`}>−{Math.round(day.penalty)}</span>
        </div>
      )}
    </div>
  );
}

type DayResult = ReturnType<typeof calculateDayScore>;

interface DetailsProps {
  result: DayResult;
  date: string;
  targets: NutritionTargets;
  state: DayState;
  onFinish: () => void;
}

function DayDetails({ result, date, targets, state, onFinish }: DetailsProps) {
  return (
    <div className="day-nutrition-tooltip-content">
      {state === 'open' && (
        <div className="day-open-note">
          <span>Der Tag ist noch nicht fertig geplant. Farben und Score kommen, sobald Mittag- und Abendessen stehen oder der Tag 90 % der Kalorien hat.</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={onFinish}><Check size={15} aria-hidden /> Tag abschließen</button>
        </div>
      )}
      {result ? (
        <>
          {state === 'done' && (
            <div className="day-details-score">
              Tages-Score <strong className={textClass(result.day.color)}>{result.day.score}</strong> von 100
            </div>
          )}
          <DayScoreBreakdown day={result.day} />
          <DayPortionOptimizer date={date} targets={targets} />
          <ProteinGapSuggestions date={date} totals={result.totals} targets={targets} />
        </>
      ) : (
        <div className="day-details-empty">Keine Nährwertdaten verfügbar</div>
      )}
    </div>
  );
}

/** Open below the anchor, or above it when there is more room there; never past the viewport edges. */
function tooltipPosition(anchor: DOMRect): React.CSSProperties {
  const margin = 8;
  const spaceBelow = window.innerHeight - anchor.bottom - 6 - margin;
  const spaceAbove = anchor.top - 6 - margin;
  const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - 340 - margin));
  return spaceBelow >= 420 || spaceBelow >= spaceAbove
    ? { top: anchor.bottom + 6, left, maxHeight: spaceBelow }
    : { bottom: window.innerHeight - anchor.top + 6, left, maxHeight: spaceAbove };
}

function DesktopTooltip({ anchor, onClose, ...details }: DetailsProps & { anchor: DOMRect; onClose: () => void }) {
  const pos = tooltipPosition(anchor);
  const { date } = details;

  useEffect(() => {
    // This day's own triggers toggle the tooltip themselves; any other click closes it.
    const handle = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.day-nutrition-portal-tooltip') && !target.closest(`[data-day-trigger="${date}"]`)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [onClose, date]);

  return createPortal(
    <div
      className="day-nutrition-portal-tooltip"
      style={{ position: 'fixed', ...pos, overflowY: 'auto', zIndex: 1000 }}
    >
      <DayDetails {...details} />
    </div>,
    document.body
  );
}

/** „Ziel um 200 kcal gesenkt“: the calorie bank evens out earlier days (see utils/calorieBank.ts). */
function BankNote({ date, short }: { date: string; short: boolean }) {
  const { calorieBank } = useMealPlan();
  const bank = calorieBank?.correctionFor(date) ?? 0;
  if (bank === 0) return null;
  const detail = calorieBank?.detailFor(date);
  const amount = Math.abs(bank);
  const title = `Das Kalorienkonto gleicht frühere Tage aus: Ziel ${bank > 0 ? '+' : '−'}${amount} kcal${detail?.limited ? `, begrenzt durch die Untergrenze – ${detail.planned - detail.applied} kcal bleiben offen` : ''}`;
  return (
    <div className="day-bank-note" title={title}>
      {short ? `Ziel ${bank > 0 ? '+' : '−'}${amount} kcal` : `Tagesziel um ${amount} kcal ${bank > 0 ? 'erhöht' : 'gesenkt'}`}
    </div>
  );
}

/**
 * A day of the plan: name and date, the score once the day is finished, the K/P bars, the chips
 * (persons, coffee, training). Score and bars open the day score breakdown and its tools. `cell` = table and picture grid (centred), `page` =
 * the day on the phone.
 */
export function DayCell({ date, layout }: { date: string; layout: 'cell' | 'grid' | 'page' }) {
  const isMobile = useIsMobile();
  const [showPopup, setShowPopup] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const { result, targets, state, finish } = useDayScore(date);
  const component = (key: 'kcal' | 'protein') => result?.day.components.find(c => c.key === key);
  const kcal = component('kcal');
  const protein = component('protein');

  const close = () => setShowPopup(false);
  const toggle = (e: React.MouseEvent<HTMLElement>) => {
    setAnchor(e.currentTarget.getBoundingClientRect());
    setShowPopup(p => !p);
  };
  const details: DetailsProps = { result, date, targets, state, onFinish: () => { finish(); close(); } };
  const day = parseISO(date);
  const scored = state === 'done' && result ? result.day : null;
  const title = kcal && protein
    ? `${kcal.actual} von ${kcal.target} kcal, ${protein.actual} von ${protein.target} g Protein – Details anzeigen`
    : state === 'empty' ? 'Noch nichts geplant' : 'Keine Nährwertdaten';

  return (
    <div className={`day-cell is-${layout}${scored ? ' has-tone' : ''}`} style={scored ? { '--tone': scoreTone(scored.score) } as CSSProperties : undefined}>
      <div className="day-cell-name">
        <strong>{format(day, 'EEEE', { locale: de })}{layout === 'page' && ','}</strong>{' '}
        <span>{format(day, layout === 'page' ? 'd. MMMM' : 'd.M.', { locale: de })}</span>
      </div>
      {scored && <DayScoreRing day={scored} date={date} onClick={toggle} />}
      <button type="button" className="day-bars" data-day-trigger={date} title={title} disabled={state === 'empty'} onClick={toggle}>
        <DayBar letter="K" name="Kalorien" component={kcal} state={state} />
        <DayBar letter="P" name="Protein" component={protein} state={state} />
      </button>
      <BankNote date={date} short={layout !== 'page'} />
      {state === 'open' && (
        <button type="button" className="day-finish" onClick={finish} title="Mehr isst du an diesem Tag nicht? Dann bekommt er Farben und Score.">
          <Check size={14} aria-hidden /> Tag abschließen
        </button>
      )}
      <span className="day-badges">
        <DayPersonsBadge date={date} />
        <CoffeeChip date={date} />
        <TrainingChip date={date} />
      </span>
      {showPopup && isMobile && (
        <ModalPortal>
          <div className="modal-backdrop" onClick={close}>
            <div className="day-nutrition-popup" role="dialog" aria-label="Nährwerte des Tages" onClick={e => e.stopPropagation()}>
              <div className="day-popup-head">
                <strong>{format(day, 'EEEE, d. MMMM', { locale: de })}</strong>
                <button type="button" className="icon-btn" onClick={close} aria-label="Schließen"><X size={20} aria-hidden /></button>
              </div>
              <DayDetails {...details} />
            </div>
          </div>
        </ModalPortal>
      )}
      {showPopup && !isMobile && anchor && <DesktopTooltip {...details} anchor={anchor} onClose={close} />}
    </div>
  );
}
