import { useMemo } from 'react';
import type { Meal } from '../types/index.js';
import type { BrowserImport } from '../utils/browserImport';
import { useMealPlan } from '../context/MealPlanContext';
import { ModalPortal } from './Modal';
import { RecipeForm } from './RecipeForm';
import type { RecipeFormData } from './RecipeForm';

/** `autoReparse`: start 🔄 „Mit aktueller Engine neu parsen“ right away (recipe view → „Auf vN umsteigen“). */
export function EditRecipeModal({ meal, onClose, autoReparse = false }: { meal: Meal; onClose: () => void; autoReparse?: boolean }) {
  const { state, updateMeal, uploadMealPhoto, deleteMealPhoto, downloadMealPhotoFromUrl } = useMealPlan();
  const allUserTags = useMemo(() => state.meals.flatMap(m => m.tags || []), [state.meals]);

  const handleSave = async (data: RecipeFormData) => {
    await updateMeal(meal.id, data.meal, data.revision);
    if (data.deletePhoto) {
      await deleteMealPhoto(meal.id);
    } else if (data.photoFile) {
      await uploadMealPhoto(meal.id, data.photoFile);
    } else if (data.remotePhotoUrl) {
      await downloadMealPhotoFromUrl(meal.id, data.remotePhotoUrl);
    }
    onClose();
  };

  return (
    <ModalPortal>
    <div className="modal-backdrop">
      <div className="modal-content recipe-modal" role="dialog" aria-modal="true" aria-label="Rezept bearbeiten" onClick={(e) => e.stopPropagation()}>
        <RecipeForm
          formId="edit-recipe-form"
          title="Rezept bearbeiten"
          initialData={meal}
          allUserTags={allUserTags}
          onSubmit={handleSave}
          onCancel={onClose}
          submitLabel="Speichern"
          showUrlParsing={true}
          autoReparse={autoReparse}
        />
      </div>
    </div>
    </ModalPortal>
  );
}

export function CreateRecipeModal({ onClose, defaultCategory, onCreated, initialImport }: {
  onClose: () => void;
  /** Page data from the 🔖 browser import (opens in the 📝 Text import, see utils/browserImport). */
  initialImport?: BrowserImport;
  /** Preset category, e.g. 'wok_sauce' from the wok builder (imports then count wok portions). */
  defaultCategory?: string;
  /** Called with the saved recipe right after it was created (before the photo upload). */
  onCreated?: (meal: Meal) => void;
}) {
  const { state, addMeal, uploadMealPhoto, downloadMealPhotoFromUrl } = useMealPlan();
  const allUserTags = useMemo(() => state.meals.flatMap(m => m.tags || []), [state.meals]);

  const handleCreate = async (data: RecipeFormData) => {
    const newMeal = await addMeal(data.meal, data.revision);
    if (newMeal) {
      onCreated?.(newMeal);
      if (data.photoFile) {
        await uploadMealPhoto(newMeal.id, data.photoFile);
      } else if (data.remotePhotoUrl) {
        await downloadMealPhotoFromUrl(newMeal.id, data.remotePhotoUrl);
      }
    }
    onClose();
  };

  const title = defaultCategory === 'wok_sauce' ? 'Neue Woksauce' : 'Neues Rezept';
  return (
    <ModalPortal>
    <div className="modal-backdrop">
      <div className="modal-content recipe-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <RecipeForm
          title={title}
          defaultCategory={defaultCategory}
          allUserTags={allUserTags}
          onSubmit={handleCreate}
          onCancel={onClose}
          submitLabel="Erstellen"
          showUrlParsing={true}
          initialImport={initialImport}
        />
      </div>
    </div>
    </ModalPortal>
  );
}
