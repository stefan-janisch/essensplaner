import type { CSSProperties, ReactNode } from 'react';
import { CalendarPlus, Heart } from 'lucide-react';
import type { Meal } from '../types/index.js';
import { recipeFacts, wrappableName } from '../utils/displayFormat';
import { scoreTone } from '../utils/nutritionColors';
import { computeNutritionScore, getScoreColor } from '../utils/nutritionScore';
import { RatingStars } from './RatingStars';
import { ProteinFit } from './RecipeCard';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

/**
 * Recipe as a list row: thumbnail, name, kcal and protein, rating, score. With `dragHandleProps` the row
 * can be dragged into the plan; `onAddToPlan` puts a button for it at the end (phone list).
 */
export function RecipeRow({ meal, onClick, onAddToPlan, hideNutrition, requiredProteinDensity, dragHandleProps, note }: {
  meal: Meal;
  onClick: () => void;
  onAddToPlan?: () => void;
  hideNutrition?: boolean;
  /** Protein density the target day needs; the row then says whether the recipe reaches it. */
  requiredProteinDensity?: number;
  dragHandleProps?: Record<string, unknown>;
  /** Line below the facts, e.g. the missing ingredients. */
  note?: ReactNode;
}) {
  const n = hideNutrition ? undefined : meal.nutritionPerServing;
  const score = n ? computeNutritionScore(n) : null;
  const facts = n ? `${Math.round(n.kcal)} kcal · ${Math.round(n.protein)} g Protein` : recipeFacts(meal, true);

  return (
    <div className={`recipe-row${score === null ? '' : ' has-tone'}${dragHandleProps ? ' is-draggable' : ''}`} onClick={onClick}
      style={score === null ? undefined : { '--tone': scoreTone(score) } as CSSProperties} {...dragHandleProps}>
      <div className="recipe-row-thumb">
        {meal.photoUrl
          ? <img src={`${API_URL}${meal.photoUrl}`} alt="" loading="lazy" draggable={false} />
          : <div className="recipe-card-photo-placeholder" aria-hidden="true" />}
      </div>
      <div className="recipe-row-body">
        <button type="button" className="recipe-row-title" onClick={e => { e.stopPropagation(); onClick(); }}>
          {wrappableName(meal.name)}
          {meal.starred && <Heart size={14} fill="currentColor" className="recipe-row-heart" aria-label="Favorit" />}
        </button>
        {facts && <p className="recipe-row-meta">{facts}</p>}
        {!!meal.rating && <RatingStars rating={meal.rating} size={13} />}
        <ProteinFit meal={meal} required={requiredProteinDensity} />
        {note}
      </div>
      {score !== null && (
        <span className="recipe-row-score">Score <strong className={`day-score-text-${getScoreColor(score)}`}>{score}</strong></span>
      )}
      {onAddToPlan && (
        <button type="button" className="icon-btn" onClick={e => { e.stopPropagation(); onAddToPlan(); }} aria-label={`„${meal.name}“ in den Plan`} title="In den Plan">
          <CalendarPlus size={20} aria-hidden />
        </button>
      )}
    </div>
  );
}
