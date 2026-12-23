import { useMemo, useRef, useState } from 'react';
import {
  Archive, ArrowLeft, CalendarDays, ChevronDown, Drumstick, Ellipsis, EllipsisVertical, Gauge, List, MessageCircle, Printer, Share2, ShoppingBasket, Target, Users, X,
} from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { useVisualMode } from '../hooks/useVisualMode';
import { usePlanScore } from '../hooks/usePlanScore';
import { formatDateRange, planDates } from '../utils/planDates';
import { BIG_EATER_FACTOR, PORTION_FACTORS, planPortionFactor, portionFactorLabel } from '../utils/planPortions';
import { openPlanChat } from '../utils/planChatStore';
import { showToast } from '../utils/toasts';
import type { MealPlan } from '../types/index.js';
import { ActionMenu } from './ActionMenu';
import { DayPopover } from './DayPopover';
import { MenuCardDialog } from './MenuCardDialog';
import { ModalPortal } from './Modal';
import { PlanScoreBadge, PlanScorePopup } from './PlanScoreBadge';
import { Choice } from './SettingsParts';
import { ShareDialog } from './ShareDialog';
import { Stepper } from './Stepper';

const personsLabel = (n: number) => `${n} ${n === 1 ? 'Person' : 'Personen'}`;

/** „1 Mahlzeit geplant“ while the plan is being filled, „2 von 6 Tagen fertig“ once days are done. */
function usePlanStatus(plan: MealPlan | null): string {
  const score = usePlanScore(plan);
  const { quickMeals } = useMealPlan();
  return useMemo(() => {
    if (!plan || plan.planType === 'menu') return '';
    if (score?.daysScored) return `${score.daysScored} von ${score.daysTotal} Tagen fertig`;
    const days = new Set(planDates(plan));
    // Single ingredients (own or a plan member's) are no meals.
    const ingredients = new Set([...quickMeals, ...(plan.sharedMeals ?? [])].filter(m => m.isIngredient).map(m => m.id));
    const count = (plan.entries ?? []).filter(e => !e.personal && days.has(e.date) && !ingredients.has(e.mealId)).length;
    return count === 0 ? 'noch nichts geplant' : `${count} ${count === 1 ? 'Mahlzeit' : 'Mahlzeiten'} geplant`;
  }, [plan, score, quickMeals]);
}

function PersonsForm({ plan }: { plan: MealPlan }) {
  const { defaultServings, updatePlanServings, updatePlanPortionFactor } = useMealPlan();
  return (
    <>
      <p className="persons-form-hint">Gilt für alle Tage des Plans. Für einzelne Tage tippst du beim Datum auf die Personen.</p>
      <Stepper label="Personen im Plan" value={plan.defaultServings ?? defaultServings} max={50}
        onChange={n => updatePlanServings(plan.id, Math.max(1, Math.round(n)))} />
      <div className="persons-form-size">
        <Choice label="Für große Esser" value={planPortionFactor(plan)}
          options={PORTION_FACTORS.map(f => ({ value: f, label: portionFactorLabel(f) || 'Normal' }))}
          onChange={f => updatePlanPortionFactor(plan.id, f)} />
        <small>Mehr von jedem Rezept und jeder einzelnen Zutat, beim Einkaufen, beim Kochen und in den Nährwerten. QuickMeals, Getränke und Extras bleiben gleich.</small>
      </div>
    </>
  );
}

/**
 * Head of a plan. Desktop: title, dates and state on the left, on the right what is used all the
 * time (persons, shopping list, table/pictures); the rest sits in the ⋯ menu. Phone: the title
 * switches between the plans, everything else is in the ⋮ menu.
 */
export function PlanHeader({ onBack, onOpenPlan, onShowShopping }: {
  onBack: () => void;
  onOpenPlan: (plan: MealPlan) => void;
  onShowShopping: () => void;
}) {
  const { activePlan, state, today, defaultServings, useOptimalPortions, setUseOptimalPortions, updatePlanPortionFactor, archivePlan, refreshPlans } = useMealPlan();
  const isMobile = useIsMobile();
  const [visualMode, setVisualMode] = useVisualMode();
  const [showScore, setShowScore] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showPersons, setShowPersons] = useState(false);
  const [showCard, setShowCard] = useState(false);
  const personsRef = useRef<HTMLButtonElement>(null);
  const status = usePlanStatus(activePlan);

  if (!activePlan) return null;
  const plan = activePlan;
  const isMenu = plan.planType === 'menu';
  const persons = plan.defaultServings ?? defaultServings;
  const factor = planPortionFactor(plan);
  const personsText = [personsLabel(persons), portionFactorLabel(factor)].filter(Boolean).join(' ');
  const dates = plan.startDate && plan.endDate ? formatDateRange(plan.startDate, plan.endDate, today) : '';

  const archive = async () => {
    await archivePlan(plan.id, true);
    onBack();
    showToast({ text: `„${plan.name}“ archiviert`, action: { label: 'Rückgängig', onClick: () => archivePlan(plan.id, false) } }, 8000);
  };

  const menuItems = [
    isMobile && { label: personsText, icon: Users, hint: 'für alle Tage des Plans', onSelect: () => setShowPersons(true) },
    isMobile && isMenu && { label: 'Menükarte drucken', icon: Printer, hint: 'schön gesetzt auf einer Seite A4', onSelect: () => setShowCard(true) },
    !isMenu && { label: 'Plan auswerten', icon: Gauge, hint: 'Score, Nährwerte und Portionen optimieren', onSelect: () => setShowScore(true) },
    {
      label: 'Für große Esser', icon: Drumstick, checked: factor > 1,
      hint: `${portionFactorLabel(factor > 1 ? factor : BIG_EATER_FACTOR).slice(1)} mehr kochen und einkaufen`,
      onSelect: () => updatePlanPortionFactor(plan.id, factor > 1 ? 1 : BIG_EATER_FACTOR),
    },
    { label: 'Passende Portionsgrößen', icon: Target, hint: 'beim Hinzufügen an dein Ziel anpassen', checked: useOptimalPortions, onSelect: () => setUseOptimalPortions(!useOptimalPortions) },
    plan.isOwner !== false && { label: 'Teilen', icon: Share2, separator: true, onSelect: () => setShowShare(true) },
    { label: 'Archivieren', icon: Archive, separator: plan.isOwner === false, onSelect: archive },
  ];

  const dialogs = (
    <>
      {showCard && <MenuCardDialog plan={plan} onClose={() => setShowCard(false)} />}
      {showScore && <PlanScorePopup plan={plan} onClose={() => setShowScore(false)} />}
      {showShare && (
        <ShareDialog planId={plan.id} collaborators={plan.collaborators || []} onClose={() => setShowShare(false)}
          onCollaboratorRemoved={() => { refreshPlans(); setShowShare(false); }} />
      )}
    </>
  );

  if (isMobile) {
    const others = state.plans.filter(p => !p.archived && p.id !== plan.id).slice(0, 8);
    return (
      <header className="plan-head is-mobile">
        <ActionMenu
          label="Plan wechseln"
          className="plan-switch"
          align="left"
          width={290}
          items={[
            ...others.map(p => ({
              label: p.name,
              icon: CalendarDays,
              hint: p.startDate && p.endDate ? formatDateRange(p.startDate, p.endDate, today) : 'Menüplan',
              onSelect: () => onOpenPlan(p),
            })),
            { label: 'Alle Pläne', icon: List, hint: 'ansehen, anlegen, Archiv', separator: others.length > 0, onSelect: onBack },
          ]}
        >
          <span className="plan-switch-name">{plan.name}</span>
          <ChevronDown size={18} aria-hidden />
        </ActionMenu>
        <PlanScoreBadge plan={plan} onOpen={() => setShowScore(true)} />
        <button type="button" className="icon-btn" onClick={() => openPlanChat()} aria-label="Mit dem Plan chatten"><MessageCircle size={21} aria-hidden /></button>
        <ActionMenu label="Plan-Optionen" icon={EllipsisVertical} items={menuItems} />
        {showPersons && (
          <ModalPortal>
            <div className="modal-backdrop is-centered" onClick={() => setShowPersons(false)}>
              <div className="small-dialog" role="dialog" aria-label="Personen im Plan" onClick={e => e.stopPropagation()}>
                <div className="day-popup-head">
                  <strong>Personen im Plan</strong>
                  <button type="button" className="icon-btn" onClick={() => setShowPersons(false)} aria-label="Schließen"><X size={20} aria-hidden /></button>
                </div>
                <PersonsForm plan={plan} />
              </div>
            </div>
          </ModalPortal>
        )}
        {dialogs}
      </header>
    );
  }

  return (
    <header className="plan-head">
      <button type="button" className="icon-btn" onClick={onBack} aria-label="Zurück zu allen Plänen" title="Alle Pläne"><ArrowLeft size={20} aria-hidden /></button>
      <div className="plan-head-title">
        <h2>{plan.name}</h2>
        <p>
          {[dates, status, plan.isOwner === false && plan.ownerEmail ? `geteilt von ${plan.ownerEmail}` : ''].filter(Boolean).join(', ')}
        </p>
      </div>
      <PlanScoreBadge plan={plan} onOpen={() => setShowScore(true)} />
      <div className="plan-head-actions">
        <button ref={personsRef} type="button" className="btn btn-outline" aria-haspopup="dialog" aria-expanded={showPersons} onClick={() => setShowPersons(v => !v)}>
          <Users size={17} aria-hidden /> {personsText}
        </button>
        {showPersons && (
          <DayPopover anchorRef={personsRef} onClose={() => setShowPersons(false)} label="Personen im Plan" estimatedHeight={290}>
            <PersonsForm plan={plan} />
          </DayPopover>
        )}
        <button type="button" className="btn btn-outline" onClick={() => openPlanChat()} title="Fragen zum Plan, Vorschläge und Änderungen"><MessageCircle size={17} aria-hidden /> Chat</button>
        <button type="button" className="btn btn-outline" onClick={onShowShopping}><ShoppingBasket size={17} aria-hidden /> Einkaufsliste</button>
        {isMenu && <button type="button" className="btn btn-outline" onClick={() => setShowCard(true)}><Printer size={17} aria-hidden /> Menükarte</button>}
        {!isMenu && (
          <div className="segmented" role="group" aria-label="Ansicht">
            <button type="button" aria-pressed={!visualMode} onClick={() => setVisualMode(false)}>Tabelle</button>
            <button type="button" aria-pressed={visualMode} onClick={() => setVisualMode(true)}>Bilder</button>
          </div>
        )}
        <ActionMenu className="icon-btn is-outlined" icon={Ellipsis} items={menuItems} />
      </div>
      {dialogs}
    </header>
  );
}
