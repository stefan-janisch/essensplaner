import { CalendarPlus, Copy, Pencil, Share2, Trash2 } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Meal } from '../types/index.js';
import { formatValue, recipeFacts, wrappableName } from '../utils/displayFormat';
import { scoreTone } from '../utils/nutritionColors';
import { computeNutritionScore, computeProteinDensity, formatProteinDensity } from '../utils/nutritionScore';
import { shareRecipe } from '../utils/shareRecipe';
import { ActionMenu } from './ActionMenu';
import { HeartButton } from './HeartButton';
import { RatingStars } from './RatingStars';
import { ScoreInfo } from './ScoreInfo';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

/** Protein per 100 kcal against what the target day still needs (add mode in the plan). */
export function ProteinFit({ meal, required }: { meal: Meal; required?: number }) {
  const density = computeProteinDensity(meal.nutritionPerServing);
  if (required === undefined || density === null) return null;
  const fits = density >= required;
  return (
    <span className={`protein-fit${fits ? ' is-fit' : ''}`} title={fits ? 'Passt ins Proteinziel des Tages' : `Für das Proteinziel des Tages bräuchte es ${formatProteinDensity(required)} g`}>
      {formatProteinDensity(density)} g je 100 kcal
    </span>
  );
}

/**
 * Recipe card: the photo stays free except for the heart; every number carries its name. „In den
 * Plan“ is the main action, the rest is in the ⋯ menu. The card is tinted by its score (`--tone`).
 */
export function RecipeCard({
  meal, onView, onEdit, onDelete, onDuplicate, onToggleStar, onAddToPlan, selected, onToggleSelect, compact, hideNutrition, dragHandleProps, requiredProteinDensity, note,
}: {
  meal: Meal;
  onView?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  onDuplicate?: () => void;
  onToggleStar: () => void;
  onAddToPlan?: () => void;
  /** Selection mode (export): a tap on the card selects it. */
  selected?: boolean;
  onToggleSelect?: () => void;
  compact?: boolean;
  hideNutrition?: boolean;
  dragHandleProps?: Record<string, unknown>;
  /** Add mode: protein density the target day needs. */
  requiredProteinDensity?: number;
  /** Line below the facts, e.g. the missing ingredients. */
  note?: React.ReactNode;
}) {
  const n = hideNutrition ? undefined : meal.nutritionPerServing;
  const facts = recipeFacts(meal, hideNutrition);
  const score = computeNutritionScore(n);
  const open = onToggleSelect ?? onView;

  return (
    <article className={`recipe-card${score === null ? '' : ' has-tone'}${selected ? ' is-selected' : ''}`} onClick={open}
      style={{ cursor: open ? undefined : 'inherit', '--tone': score === null ? undefined : scoreTone(score) } as CSSProperties}>
      <div className={`recipe-card-photo${compact ? ' recipe-card-photo-compact' : ''}`} style={dragHandleProps ? { cursor: 'grab' } : undefined} {...dragHandleProps}>
        {meal.photoUrl
          ? <img src={`${API_URL}${meal.photoUrl}`} alt="" loading="lazy" style={{ pointerEvents: 'none' }} />
          : <div className="recipe-card-photo-placeholder" aria-hidden="true" />}
      </div>
      {onToggleSelect ? (
        <input type="checkbox" className="recipe-card-select" checked={selected || false} aria-label={`„${meal.name}“ auswählen`}
          onChange={onToggleSelect} onClick={e => e.stopPropagation()} />
      ) : (
        <HeartButton onPhoto active={meal.starred} name={meal.name} onToggle={onToggleStar} />
      )}
      <div className="recipe-card-body">
        <h3 className="recipe-card-title">
          {onView && !onToggleSelect ? <button type="button" onClick={e => { e.stopPropagation(); onView(); }}>{wrappableName(meal.name)}</button> : wrappableName(meal.name)}
        </h3>
        {(facts || !!meal.rating) && (
          <div className="recipe-card-facts">{facts}{!!meal.rating && <RatingStars rating={meal.rating} size={16} />}</div>
        )}
        <div className="recipe-card-values">
          {n && <span><strong>{formatValue(Math.round(n.protein))} g</strong> Protein</span>}
          {n && <ScoreInfo meal={meal} />}
        </div>
        <ProteinFit meal={meal} required={requiredProteinDensity} />
        {note}
      </div>
      {!onToggleSelect && (onAddToPlan || onEdit) && (
        <div className="recipe-card-actions" onClick={e => e.stopPropagation()}>
          {onAddToPlan && <button type="button" className="recipe-card-add" onClick={onAddToPlan}><CalendarPlus size={18} aria-hidden /> In den Plan</button>}
          <ActionMenu
            label={`Aktionen für „${meal.name}“`}
            items={[
              onEdit && { label: 'Bearbeiten', icon: Pencil, onSelect: onEdit },
              onDuplicate && { label: 'Duplizieren', icon: Copy, onSelect: onDuplicate },
              { label: 'Teilen', icon: Share2, hint: 'Link kopieren', onSelect: () => shareRecipe(meal) },
              onDelete && { label: 'Löschen', icon: Trash2, danger: true, separator: true, onSelect: onDelete },
            ]}
          />
        </div>
      )}
    </article>
  );
}
