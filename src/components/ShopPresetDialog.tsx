import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent, Modifier } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Merge, Trash2, Undo2, X } from 'lucide-react';
import { OTHER_CATEGORY } from '../constants/shoppingCategories';
import { categoryLabel, groupKey, groupLabel, mergeGroups, renameGroup, splitGroup } from '../utils/shoppingCategories';
import type { ShopGroup, ShopPreset } from '../utils/shoppingCategories';
import { ConfirmDialog } from './ConfirmDialog';
import { ModalPortal } from './Modal';

const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 });

function GroupRow({ group, picking, isPicked, onPick, onJoin, onSplit, onRename }: {
  group: ShopGroup;
  /** Another group is waiting to be put together with this one. */
  picking: boolean;
  isPicked: boolean;
  onPick: () => void;
  onJoin: () => void;
  onSplit: (id: string) => void;
  onRename: (label: string) => void;
}) {
  const label = groupLabel(group);
  // The first category identifies the row: the group's key changes when something is added to it.
  // Translate, not Transform: that would also stretch the row to the height of the ones it passes.
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: group.ids[0], disabled: picking });
  const [name, setName] = useState<string | null>(null);
  const finish = (save: boolean) => {
    if (name !== null && save && name.trim() !== label) onRename(name);
    setName(null);
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
  };

  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`shop-stop${isDragging ? ' is-dragging' : ''}${isPicked ? ' is-picked' : ''}${picking && !isPicked ? ' is-target' : ''}`}
      onClick={picking && !isPicked ? onJoin : undefined}>
      <div className="shop-stop-card">
        <div className="shop-stop-text">
          {name !== null ? (
            <input className="input" aria-label={`Neuer Name für „${label}“`} value={name} maxLength={60} autoFocus
              onChange={e => setName(e.target.value)} onFocus={e => e.target.select()} onBlur={() => finish(true)} onKeyDown={onKeyDown} />
          ) : (
            <button type="button" className="shop-stop-name" title="Umbenennen" disabled={picking} onClick={() => setName(label)}>{label}</button>
          )}
          {group.ids.length > 1 && (
            <ul className="shop-stop-parts">
              {group.ids.map(id => (
                <li key={id}>
                  <button type="button" disabled={picking} onClick={() => onSplit(id)} aria-label={`${categoryLabel(id)} herausnehmen`} title="Herausnehmen">
                    {categoryLabel(id)} <X size={14} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {picking ? (
          !isPicked && <button type="button" className="shop-stop-join" aria-label={`Mit „${label}“ zusammenlegen`}>Hierher</button>
        ) : (
          <>
            <button type="button" className="icon-btn" onClick={onPick} aria-label={`„${label}“ zusammenlegen`} title="Zusammenlegen">
              <Merge size={18} aria-hidden />
            </button>
            <button type="button" className="shop-stop-grip" ref={setActivatorNodeRef} {...attributes} {...listeners}
              aria-label={`„${label}“ verschieben`} title="Ziehen zum Verschieben">
              <GripVertical size={18} aria-hidden />
            </button>
          </>
        )}
      </div>
    </li>
  );
}

/**
 * 🏬 The way through one shop: drag the categories into order, put together what lies together.
 * `preset` null = a new shop, starting from `start`.
 */
export function ShopPresetDialog({ preset, start, isShared, onSave, onDelete, onClose }: {
  preset: ShopPreset | null;
  start: ShopGroup[];
  /** The user shares plans: changes count for others too. */
  isShared: boolean;
  onSave: (name: string, groups: ShopGroup[]) => Promise<void>;
  onDelete?: () => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(preset?.name ?? '');
  const [groups, setGroups] = useState(start);
  const [past, setPast] = useState<ShopGroup[][]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState<'discard' | 'delete' | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = useMemo(() => groups.map(g => g.ids[0]), [groups]);
  const [initial] = useState(() => JSON.stringify([preset?.name ?? '', start]));
  const dirty = JSON.stringify([name.trim(), groups]) !== initial;

  const change = (next: ShopGroup[]) => {
    if (next === groups) return;
    setPast(p => [...p.slice(-49), groups]);
    setGroups(next);
  };
  const undo = () => {
    setGroups(past[past.length - 1]);
    setPast(past.slice(0, -1));
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) change(arrayMove(groups, ids.indexOf(String(active.id)), ids.indexOf(String(over.id))));
  };
  const close = () => (dirty ? setAsking('discard') : onClose());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || asking || e.defaultPrevented) return;
      if (picked) setPicked(null); else close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const run = async (action: () => Promise<void>) => {
    setSaving(true);
    setError('');
    try {
      await action();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Das hat nicht geklappt.');
      setSaving(false);
    }
  };
  const save = () => {
    if (!name.trim()) {
      setError('Gib dem Geschäft einen Namen.');
      nameRef.current?.focus();
      return;
    }
    run(() => onSave(name.trim(), groups));
  };

  const pickedGroup = groups.find(g => groupKey(g) === picked);
  const title = preset ? 'Geschäft bearbeiten' : 'Neues Geschäft';

  return (
    <ModalPortal>
      <div className="modal-backdrop" onClick={close}>
        <div className="modal-content shop-preset" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
          <header>
            <h2>{title}</h2>
            <button type="button" className="icon-btn" onClick={close} aria-label="Schließen"><X size={20} aria-hidden /></button>
          </header>
          <div className="shop-preset-body">
            <label className="shop-preset-name">
              <span>Name</span>
              <input ref={nameRef} className="input" type="text" maxLength={60} autoComplete="off" placeholder="z. B. Hofer Moserhofgasse"
                value={name} onChange={e => { setName(e.target.value); setError(''); }} />
            </label>
            <p className="shop-preset-hint">
              Zieh die Kategorien in die Reihenfolge, in der du daran vorbeikommst. Mit <Merge size={15} aria-label="Zusammenlegen" /> legst du zusammen, was beieinander liegt. Tipp auf einen Namen, um ihn zu ändern.
            </p>
            <div className={`shop-preset-bar${pickedGroup ? ' is-picking' : ''}`} role="status">
              <span>{pickedGroup ? `„${groupLabel(pickedGroup)}“ zusammenlegen mit …` : 'Eingang'}</span>
              {pickedGroup
                ? <button type="button" className="btn btn-outline btn-sm" onClick={() => setPicked(null)}>Abbrechen</button>
                : <button type="button" className="link-btn" onClick={undo} disabled={past.length === 0}><Undo2 size={16} aria-hidden /> Rückgängig</button>}
            </div>
            <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[verticalOnly]} onDragEnd={onDragEnd}>
              <SortableContext items={ids} strategy={verticalListSortingStrategy}>
                <ol className="shop-route">
                  {groups.map(g => {
                    const key = groupKey(g);
                    return (
                      <GroupRow key={g.ids[0]} group={g} picking={picked !== null} isPicked={picked === key}
                        onPick={() => setPicked(key)}
                        onJoin={() => { change(mergeGroups(groups, picked!, key)); setPicked(null); }}
                        onSplit={id => change(splitGroup(groups, key, id))}
                        onRename={label => change(renameGroup(groups, key, label))} />
                    );
                  })}
                </ol>
              </SortableContext>
            </DndContext>
            <p className="shop-preset-end">Kassa. „{OTHER_CATEGORY.label}“ steht immer am Ende der Liste.</p>
          </div>
          <footer>
            {error && <p className="shop-preset-error" role="alert">{error}</p>}
            {isShared && !error && <p>Gilt auch für alle, mit denen du Pläne teilst.</p>}
            <div>
              {onDelete && (
                <button type="button" className="icon-btn" onClick={() => setAsking('delete')} disabled={saving} aria-label="Geschäft löschen" title="Geschäft löschen">
                  <Trash2 size={19} aria-hidden />
                </button>
              )}
              <button type="button" className="btn btn-outline" onClick={close}>Abbrechen</button>
              <button type="button" className="btn btn-primary" onClick={save} disabled={saving || (preset !== null && !dirty)}>Speichern</button>
            </div>
          </footer>
        </div>
      </div>
      {asking === 'discard' && (
        <ConfirmDialog title="Änderungen verwerfen?" confirmLabel="Verwerfen" onClose={() => setAsking(null)} onConfirm={onClose}>
          Die neue Reihenfolge ist noch nicht gespeichert.
        </ConfirmDialog>
      )}
      {asking === 'delete' && onDelete && (
        <ConfirmDialog title={`„${preset?.name}“ löschen?`} confirmLabel="Löschen" onClose={() => setAsking(null)}
          onConfirm={() => { setAsking(null); run(onDelete); }}>
          Die Reihenfolge ist dann {isShared ? 'für alle, mit denen du Pläne teilst, ' : ''}weg. Die Kategorien der Lebensmittel bleiben.
        </ConfirmDialog>
      )}
    </ModalPortal>
  );
}
