/**
 * Building blocks of the recipe form (RecipeForm.tsx): ingredient sheet with drag handles,
 * shopping sheet, photo tile, servings stepper, star rating, tag rows and the section nav.
 * Pure presentation — the form keeps all state and the import / AI logic.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import {
  DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors,
} from '@dnd-kit/core';
import type { DragEndEvent, Modifier } from '@dnd-kit/core';
import {
  SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, ImagePlus, Minus, Plus, Search, Star, Trash2, Upload, X } from 'lucide-react';
import type { Ingredient } from '../types/index.js';
import { formatTag, parseTag } from '../constants/tags';

/**
 * A row of the recipe form. Recipe-ingredient amounts may be ranges ("150-200"): the raw text is
 * kept while editing. Heading rows (`isHeading`, text in `name`) exist only in the form — on save
 * they become the `section` of the ingredients below them (utils/ingredientSections).
 * `rowKey` is a client-only id for drag and drop and focus; it is never saved.
 */
export type FormIngredient = Ingredient & { amountText?: string; isHeading?: boolean; rowKey?: string };

/** Units offered while typing (free text stays allowed). */
const UNIT_SUGGESTIONS = ['g', 'kg', 'ml', 'l', 'Stück', 'EL', 'TL', 'Prise', 'Zehen', 'Dose', 'Bund', 'Packung', 'Scheiben', 'Handvoll', 'NB'];

const isToTaste = (unit: string) => unit === 'NB' || unit === 'Nach Belieben';

// After the click has set its cursor — but not once Tab moved on (select() pulls the focus back) or
// typing has begun (the next key would replace the first one).
const selectOnFocus = (e: ReactFocusEvent<HTMLInputElement>) => {
  const el = e.target;
  const { value } = el;
  setTimeout(() => { if (document.activeElement === el && el.value === value) el.select(); });
};

// Drag only up and down.
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

function UnitSuggestions({ id }: { id: string }) {
  return (
    <datalist id={id}>
      {UNIT_SUGGESTIONS.map(u => <option key={u} value={u} />)}
    </datalist>
  );
}

/** Focus requests across re-renders: the input registers itself by key, the request waits for it. */
function useFocusRegistry() {
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const pending = useRef<string | null>(null);
  useEffect(() => {
    if (!pending.current) return;
    const el = inputs.current.get(pending.current);
    if (el) { el.focus(); pending.current = null; }
  });
  const register = (key: string) => (el: HTMLInputElement | null) => {
    if (el) inputs.current.set(key, el); else inputs.current.delete(key);
  };
  const focus = (key: string) => { pending.current = key; };
  return { register, focus };
}

// ---------------------------------------------------------------------------------------------
// Recipe ingredients
// ---------------------------------------------------------------------------------------------

function SortableIngredientRow({ row, index, total, register, onChange, onEnter, onRemove }: {
  row: FormIngredient;
  index: number;
  total: number;
  register: (key: string) => (el: HTMLInputElement | null) => void;
  onChange: (field: 'name' | 'amountText' | 'unit', value: string) => void;
  onEnter: () => void;
  onRemove: () => void;
}) {
  const key = row.rowKey!;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: key });
  const style = { transform: CSS.Transform.toString(transform), transition };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter(); }
  };
  const handle = (
    <button type="button" className="rf-grip" ref={setActivatorNodeRef} {...attributes} {...listeners}
      aria-label={`${row.isHeading ? 'Abschnitt' : 'Zutat'} ${row.name || index + 1} verschieben`} title="Ziehen zum Verschieben">
      <GripVertical size={16} aria-hidden />
    </button>
  );

  if (row.isHeading) {
    return (
      <div ref={setNodeRef} style={style} className={`rf-ing-row is-heading${isDragging ? ' is-dragging' : ''}`}>
        {handle}
        <input ref={register(key)} className="rf-cell rf-cell-heading" type="text" value={row.name}
          placeholder="Abschnitt, z.B. Für den Teig" aria-label="Abschnitt (Zwischenüberschrift)"
          onChange={(e) => onChange('name', e.target.value)} onKeyDown={onKeyDown} />
        <button type="button" className="rf-icon-btn is-danger" onClick={onRemove} aria-label="Abschnitt entfernen" title="Abschnitt entfernen">
          <X size={16} aria-hidden />
        </button>
      </div>
    );
  }

  const nb = isToTaste(row.unit);
  return (
    <div ref={setNodeRef} style={style} className={`rf-ing-row${nb ? ' is-to-taste' : ''}${isDragging ? ' is-dragging' : ''}`}>
      {handle}
      <input ref={register(key)} className="rf-cell rf-cell-amount" type="text" inputMode="decimal" value={row.amountText ?? ''}
        placeholder={nb ? '–' : 'Menge'} aria-label={`Menge ${row.name || `Zutat ${index + 1}`}`}
        title="Menge, auch als Bereich wie 150-200" onChange={(e) => onChange('amountText', e.target.value)} onKeyDown={onKeyDown} />
      <input className="rf-cell rf-cell-unit" type="text" value={row.unit} placeholder="Einh." list="rf-unit-list"
        aria-label={`Einheit ${row.name || `Zutat ${index + 1}`}`} title={nb ? 'NB = nach Belieben' : undefined}
        onChange={(e) => onChange('unit', e.target.value)} onKeyDown={onKeyDown}
        onFocus={selectOnFocus} />
      <input className="rf-cell rf-cell-name" type="text" value={row.name} placeholder="Zutat"
        aria-label={`Zutat ${index + 1}`} onChange={(e) => onChange('name', e.target.value)} onKeyDown={onKeyDown} />
      <button type="button" className="rf-icon-btn is-danger" onClick={onRemove} disabled={total <= 1 && !row.name && !row.amountText}
        aria-label={`${row.name || 'Zutat'} entfernen`} title="Zutat entfernen">
        <X size={16} aria-hidden />
      </button>
    </div>
  );
}

/**
 * The recipe's ingredient list as one editable sheet, written like a recipe: drag handle, amount, unit, name, remove.
 * Enter adds a row below; heading rows group the rows after them.
 */
export function IngredientSheet({ rows, onRowsChange, newRow, newHeading, invalid }: {
  rows: FormIngredient[];
  onRowsChange: (rows: FormIngredient[]) => void;
  newRow: () => FormIngredient;
  newHeading: () => FormIngredient;
  invalid?: boolean;
}) {
  const { register, focus } = useFocusRegistry();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const keys = useMemo(() => rows.map(r => r.rowKey!), [rows]);
  const ingredientCount = rows.filter(r => !r.isHeading).length;

  const update = (index: number, field: 'name' | 'amountText' | 'unit', value: string) =>
    onRowsChange(rows.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
  const insertAfter = (index: number, row: FormIngredient) => {
    const next = [...rows];
    next.splice(index + 1, 0, row);
    onRowsChange(next);
    focus(row.rowKey!);
  };
  const remove = (index: number) => {
    const next = rows.filter((_, i) => i !== index);
    // The list always keeps one ingredient row to type into.
    onRowsChange(next.some(r => !r.isHeading) ? next : [...next, newRow()]);
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    onRowsChange(arrayMove(rows, keys.indexOf(String(active.id)), keys.indexOf(String(over.id))));
  };
  const append = (row: FormIngredient) => insertAfter(rows.length - 1, row);

  return (
    <div className={`rf-sheet${invalid ? ' is-invalid' : ''}`}>
      <div className="rf-sheet-head" aria-hidden>
        <span />
        <span>Menge</span>
        <span>Einheit</span>
        <span>Zutat</span>
        <span />
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[verticalOnly]} onDragEnd={onDragEnd}>
        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
          {rows.map((row, index) => (
            <SortableIngredientRow key={row.rowKey} row={row} index={index} total={ingredientCount} register={register}
              onChange={(field, value) => update(index, field, value)}
              onEnter={() => insertAfter(index, newRow())}
              onRemove={() => remove(index)} />
          ))}
        </SortableContext>
      </DndContext>
      <UnitSuggestions id="rf-unit-list" />
      <div className="rf-sheet-add">
        <button type="button" className="rf-add-btn" onClick={() => append(newRow())}>
          <Plus size={16} aria-hidden /> Zutat
        </button>
        <button type="button" className="rf-add-btn" onClick={() => append(newHeading())}
          title="Zwischenüberschrift wie „Für den Teig“ – am Griff an die richtige Stelle ziehen">
          <Plus size={16} aria-hidden /> Abschnitt
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Shopping ingredients
// ---------------------------------------------------------------------------------------------

/** What goes on the shopping list (g / ml / Stück / NB): a flat sheet, numbers only. */
export function ShoppingSheet({ rows, onRowsChange }: {
  rows: Ingredient[];
  onRowsChange: (rows: Ingredient[]) => void;
}) {
  const { register, focus } = useFocusRegistry();
  const keyPrefix = useId();
  const update = (index: number, change: Partial<Ingredient>) =>
    onRowsChange(rows.map((r, i) => (i === index ? { ...r, ...change } : r)));
  const insertAt = (index: number) => {
    const next = [...rows];
    next.splice(index, 0, { name: '', amount: 0, unit: '' });
    onRowsChange(next);
    focus(`${keyPrefix}-${index}`);
  };
  const onKeyDown = (index: number) => (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); insertAt(index + 1); }
  };

  return (
    <div className="rf-sheet is-flat">
      {rows.length > 0 && (
        <div className="rf-sheet-head" aria-hidden>
          <span>Menge</span>
          <span>Einheit</span>
          <span>Zutat</span>
          <span />
        </div>
      )}
      {rows.map((ing, index) => (
        <div key={index} className={`rf-ing-row${isToTaste(ing.unit) ? ' is-to-taste' : ''}`}>
          <input ref={register(`${keyPrefix}-${index}`)} className="rf-cell rf-cell-amount" type="number" inputMode="decimal" step="any" min="0" value={ing.amount || ''} placeholder="Menge"
            aria-label={`Menge ${ing.name || `Einkaufszutat ${index + 1}`}`}
            onChange={(e) => update(index, { amount: parseFloat(e.target.value) || 0 })} onKeyDown={onKeyDown(index)} />
          <input className="rf-cell rf-cell-unit" type="text" value={ing.unit} placeholder="Einh." list="rf-shop-unit-list"
            aria-label={`Einheit ${ing.name || `Einkaufszutat ${index + 1}`}`}
            onChange={(e) => update(index, { unit: e.target.value })} onKeyDown={onKeyDown(index)}
            onFocus={selectOnFocus} />
          <input className="rf-cell rf-cell-name" type="text" value={ing.name} placeholder="Zutat"
            aria-label={`Einkaufszutat ${index + 1}`} onChange={(e) => update(index, { name: e.target.value })} onKeyDown={onKeyDown(index)} />
          <button type="button" className="rf-icon-btn is-danger" onClick={() => onRowsChange(rows.filter((_, i) => i !== index))}
            aria-label={`${ing.name || 'Einkaufszutat'} entfernen`} title="Entfernen">
            <X size={16} aria-hidden />
          </button>
        </div>
      ))}
      <datalist id="rf-shop-unit-list">
        {['g', 'ml', 'Stück', 'NB'].map(u => <option key={u} value={u} />)}
      </datalist>
      <div className="rf-sheet-add">
        <button type="button" className="rf-add-btn" onClick={() => insertAt(rows.length)}>
          <Plus size={16} aria-hidden /> Einkaufszutat
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Photo, servings, rating
// ---------------------------------------------------------------------------------------------

export function PhotoTile({ src, note, onUpload, onSearch, onRemove }: {
  src: string | null;
  note?: string | null;
  onUpload: () => void;
  onSearch: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="rf-photo">
      {src ? (
        <div className="rf-photo-frame">
          <img src={src} alt="Rezeptfoto" />
          <div className="rf-photo-actions">
            <button type="button" onClick={onUpload} title="Anderes Foto hochladen" aria-label="Anderes Foto hochladen"><Upload size={16} aria-hidden /></button>
            <button type="button" onClick={onSearch} title="Im Web nach einem Foto suchen" aria-label="Im Web nach einem Foto suchen"><Search size={16} aria-hidden /></button>
            <button type="button" onClick={onRemove} title="Foto entfernen" aria-label="Foto entfernen"><Trash2 size={16} aria-hidden /></button>
          </div>
        </div>
      ) : (
        <div className="rf-photo-empty">
          <ImagePlus size={28} aria-hidden />
          <div className="rf-photo-empty-actions">
            <button type="button" className="rf-btn" onClick={onUpload}><Upload size={15} aria-hidden /> Hochladen</button>
            <button type="button" className="rf-btn" onClick={onSearch}><Search size={15} aria-hidden /> Im Web suchen</button>
          </div>
        </div>
      )}
      {note && <p className="rf-hint">{note}</p>}
    </div>
  );
}

export function ServingsStepper({ id, value, onChange }: { id: string; value: number; onChange: (n: number) => void }) {
  return (
    <div className="rf-stepper">
      <button type="button" onClick={() => onChange(Math.max(1, (value || 1) - 1))} disabled={value <= 1} aria-label="Eine Portion weniger">
        <Minus size={16} aria-hidden />
      </button>
      <input id={id} className="rf-input" type="number" min="1" inputMode="numeric" value={value || ''}
        onChange={(e) => onChange(parseInt(e.target.value) || 0)} onBlur={() => { if (!value) onChange(1); }} required />
      <button type="button" onClick={() => onChange((value || 0) + 1)} aria-label="Eine Portion mehr">
        <Plus size={16} aria-hidden />
      </button>
    </div>
  );
}

export function RatingInput({ value, onChange, labelId }: { value: number; onChange: (n: number) => void; labelId: string }) {
  return (
    <div className="rf-rating" role="group" aria-labelledby={labelId}>
      {[1, 2, 3, 4, 5].map(star => (
        <button key={star} type="button" className={star <= value ? 'is-on' : undefined}
          onClick={() => onChange(value === star ? 0 : star)} aria-pressed={star <= value}
          aria-label={value === star ? `${star} ${star === 1 ? 'Stern' : 'Sterne'} – nochmal tippen zum Entfernen` : `${star} ${star === 1 ? 'Stern' : 'Sterne'}`}>
          <Star size={22} aria-hidden fill={star <= value ? 'currentColor' : 'none'} />
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------------------------

/** One tag group (Küche, Ernährung …): preset chips, own values, and „+ eigene“ with suggestions. */
export function TagGroupRow({ groupKey, label, predefinedValues, selectedTags, allKnownValues, onToggle, onAdd, onRemove }: {
  groupKey: string;
  label: string;
  predefinedValues: string[];
  selectedTags: string[];
  allKnownValues: string[];
  onToggle: (tag: string) => void;
  onAdd: (tag: string) => void;
  onRemove: (tag: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [input, setInput] = useState('');
  const labelId = useId();

  const selectedValues = selectedTags
    .map(t => parseTag(t))
    .filter(p => p && p.key === groupKey)
    .map(p => p!.value);
  const allValues = useMemo(() => [...new Set([...predefinedValues, ...allKnownValues])].sort(), [predefinedValues, allKnownValues]);
  const query = input.trim().toLowerCase();
  const suggestions = allValues.filter(v => !selectedValues.includes(v) && (!query || v.toLowerCase().includes(query))).slice(0, 12);

  const add = (value: string) => {
    const v = value.trim().toLowerCase();
    if (v && !selectedValues.includes(v)) onAdd(formatTag(groupKey, v));
    setInput('');
    setAdding(false);
  };

  return (
    <div className="rf-tag-group" role="group" aria-labelledby={labelId}>
      <span className="rf-tag-label" id={labelId}>{label}</span>
      <div className="rf-chips">
        {predefinedValues.map(value => {
          const tag = formatTag(groupKey, value);
          const on = selectedTags.includes(tag);
          return (
            <button key={value} type="button" className={`rf-chip${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => onToggle(tag)}>
              {value}
            </button>
          );
        })}
        {selectedValues.filter(v => !predefinedValues.includes(v)).map(value => (
          <button key={value} type="button" className="rf-chip is-on" onClick={() => onRemove(formatTag(groupKey, value))}
            aria-label={`${value} entfernen`}>
            {value} <X size={13} aria-hidden />
          </button>
        ))}
        {adding ? (
          <span className="rf-chip-input">
            <input className="rf-input" type="text" value={input} autoFocus placeholder={`${label} …`} aria-label={`${label} hinzufügen`}
              onChange={(e) => setInput(e.target.value)}
              onBlur={() => setTimeout(() => { setAdding(false); setInput(''); }, 150)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); if (input.trim()) add(input); }
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAdding(false); setInput(''); }
              }} />
            {suggestions.length > 0 && (
              <ul className="rf-suggestions" role="listbox">
                {suggestions.map(v => (
                  <li key={v}>
                    <button type="button" tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); add(v); }}>{v}</button>
                  </li>
                ))}
              </ul>
            )}
          </span>
        ) : (
          <button type="button" className="rf-chip is-add" onClick={() => setAdding(true)} aria-label={`Eigenen Wert für ${label} hinzufügen`}>
            <Plus size={13} aria-hidden /> eigener
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------

export type FormSection = { id: string; label: string; count?: number };

/** Jump links to the form's sections; the one being read is marked. */
export function SectionNav({ sections, active, onJump }: { sections: FormSection[]; active: string; onJump: (id: string) => void }) {
  const navRef = useRef<HTMLElement>(null);
  // Phones: keep the marked link visible when the row is wider than the screen.
  useEffect(() => {
    const nav = navRef.current;
    const link = nav?.querySelector<HTMLElement>('.is-active');
    if (nav && link) nav.scrollTo({ left: link.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2 });
  }, [active]);
  return (
    <nav className="rf-nav" aria-label="Abschnitte des Formulars" ref={navRef}>
      {sections.map(s => (
        <button key={s.id} type="button" className={s.id === active ? 'is-active' : undefined}
          aria-current={s.id === active ? 'true' : undefined} onClick={() => onJump(s.id)}>
          {s.label}
          {s.count != null && s.count > 0 && <span className="rf-nav-count">{s.count}</span>}
        </button>
      ))}
    </nav>
  );
}

/** A titled part of the form; `actions` sit on the right of the title. */
export function FormSectionBlock({ id, title, actions, sectionRef, children }: {
  id: string;
  title: ReactNode;
  actions?: ReactNode;
  sectionRef?: (el: HTMLElement | null) => void;
  children: ReactNode;
}) {
  const headingId = `rf-${id}-title`;
  return (
    <section className="rf-section" data-section={id} ref={sectionRef} aria-labelledby={headingId}>
      <div className="rf-section-head">
        <h4 id={headingId}>{title}</h4>
        {actions && <div className="rf-section-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
