import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { Archive, ArchiveRestore, LogOut, Pencil, Plus, Search, Share2, Trash2, X } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { useScoringInputs } from '../hooks/usePlanScore';
import { currentPlan, formatDateRange, planDates } from '../utils/planDates';
import { showToast } from '../utils/toasts';
import { ActionMenu } from './ActionMenu';
import { CreatePlanForm } from './CreatePlanForm';
import { ModalPortal } from './Modal';
import { PlanScoreBadge } from './PlanScoreBadge';
import { ShareDialog } from './ShareDialog';
import type { Meal, MealPlan, MealType, PlanType } from '../types/index.js';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';
/** The archive starts with the latest ones: every row loads its plan for photos and score. */
const ARCHIVE_ROWS = 6;
/** Whose photo stands for a day: the main meals first. */
const PHOTO_ORDER: MealType[] = ['dinner', 'lunch', 'food', 'breakfast', 'snacks', 'misc'];

/** The planned meals of a plan (or of one of its days), main meals first, each recipe once. */
function plannedMeals(plan: MealPlan, mealsById: Map<string, Meal>, date?: string): Meal[] {
  const entries = (plan.entries ?? [])
    .filter(e => !e.personal && e.mealType !== 'drinks' && (!date || e.date === date))
    .sort((a, b) => PHOTO_ORDER.indexOf(a.mealType) - PHOTO_ORDER.indexOf(b.mealType));
  return [...new Set(entries.map(e => e.mealId))].map(id => mealsById.get(id)).filter((m): m is Meal => !!m);
}

/** „22. bis 28. Dezember, 14 Mahlzeiten, geteilt mit 1 Person“ */
function planMeta(plan: MealPlan, today: string): string {
  const count = plan.entries ? plan.entries.filter(e => !e.personal).length : plan.entryCount ?? 0;
  const people = plan.collaborators?.length ?? 0;
  return [
    plan.startDate && plan.endDate && formatDateRange(plan.startDate, plan.endDate, today),
    plan.planType === 'menu'
      ? (plan.courses ? `Menü mit ${plan.courses.length} ${plan.courses.length === 1 ? 'Gang' : 'Gängen'}` : 'Menüplan')
      : count === 0 ? 'noch leer' : `${count} ${count === 1 ? 'Mahlzeit' : 'Mahlzeiten'}`,
    plan.isOwner === false
      ? `geteilt von ${plan.ownerEmail ?? 'jemand anderem'}`
      : people > 0 && `geteilt mit ${people} ${people === 1 ? 'Person' : 'Personen'}`,
  ].filter(Boolean).join(', ');
}

interface PlanItemProps {
  plan: MealPlan;
  today: string;
  /** The plan's name, or the field to rename it. */
  name: ReactNode;
  menu: ReactNode;
  onOpen: () => void;
}

/** The running (or next) plan: one picture per day. */
function CurrentPlanCard({ plan, today, name, menu, onOpen }: PlanItemProps) {
  const { mealsById } = useScoringInputs(plan);
  const daysRef = useRef<HTMLOListElement>(null);
  const loaded = !!plan.entries;

  // Phone: the days scroll sideways, today comes into view.
  useEffect(() => {
    const strip = daysRef.current;
    const day = strip?.querySelector<HTMLElement>('.is-today');
    if (strip && day) strip.scrollLeft = day.offsetLeft - (strip.clientWidth - day.offsetWidth) / 2;
  }, [loaded]);

  return (
    <section className="po-now">
      <div className="po-now-head">
        <div className="po-now-title">
          <h3>{name}</h3>
          <p>{planMeta(plan, today)} <PlanScoreBadge plan={plan} /></p>
        </div>
        <button type="button" className="btn btn-primary" onClick={onOpen}>Plan öffnen</button>
        {menu}
      </div>
      <ol className="po-days" ref={daysRef} onClick={onOpen}>
        {planDates(plan).map(date => {
          const meals = plannedMeals(plan, mealsById, date);
          const photos = meals.filter(m => m.photoUrl).slice(0, 2);
          return (
            <li key={date} className={date === today ? 'is-today' : undefined} title={meals.map(m => m.name).join(', ') || undefined}>
              <span>{date === today ? 'Heute' : format(parseISO(date), 'EEEEEE d.', { locale: de })}</span>
              <div className={`po-day-photo${meals.length === 0 ? ' is-empty' : ''}`}>
                {photos.map(m => <img key={m.id} src={`${API_URL}${m.photoUrl}`} alt={m.name} loading="lazy" />)}
                {meals.length > 0 && photos.length === 0 && <div className="recipe-card-photo-placeholder" aria-hidden />}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function PlanRow({ plan, today, name, menu, onOpen }: PlanItemProps) {
  const { mealsById } = useScoringInputs(plan);
  const photos = plannedMeals(plan, mealsById).filter(m => m.photoUrl).slice(0, 5);
  return (
    <li className="po-row" onClick={onOpen}>
      <div className="po-row-text">
        {name}
        <p>{planMeta(plan, today)}</p>
      </div>
      {photos.length > 0 && (
        <div className="po-row-photos" aria-hidden>
          {photos.map(m => <img key={m.id} src={`${API_URL}${m.photoUrl}`} alt="" loading="lazy" />)}
        </div>
      )}
      <PlanScoreBadge plan={plan} />
      {menu}
    </li>
  );
}

function RenameField({ plan, onDone }: { plan: MealPlan; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(plan.name);
  // Enter and Escape close the field, which blurs it: only the first of the two counts.
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input className="input po-rename" aria-label="Name des Plans" autoFocus value={value}
      onClick={e => e.stopPropagation()}
      onChange={e => setValue(e.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={e => { if (e.key === 'Enter') finish(value); if (e.key === 'Escape') finish(null); }} />
  );
}

function DeletePlanDialog({ plan, onConfirm, onClose }: { plan: MealPlan; onConfirm: () => void; onClose: () => void }) {
  const leaving = plan.isOwner === false;
  const title = leaving ? 'Plan verlassen?' : 'Plan löschen?';
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <ModalPortal>
      <div className="modal-backdrop is-centered" onClick={onClose}>
        <div className="modal-content small-dialog" role="alertdialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
          <h2>{title}</h2>
          <p>
            {leaving
              ? <>Du siehst „{plan.name}“ dann nicht mehr. Für die anderen bleibt der Plan bestehen.</>
              : <>„{plan.name}“ wird endgültig gelöscht{plan.collaborators?.length ? ', auch für alle, mit denen du ihn teilst' : ''}. Deine Rezepte bleiben.</>}
          </p>
          <div className="small-dialog-actions">
            <button type="button" className="btn btn-outline" autoFocus onClick={onClose}>Abbrechen</button>
            <button type="button" className="btn btn-danger" onClick={onConfirm}>{leaving ? 'Verlassen' : 'Löschen'}</button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

/** Plans page: the current plan with its days, the others and the archive as rows. */
export function MealPlanOverview({ onOpenPlan }: { onOpenPlan: (planId: number, planType?: PlanType) => void }) {
  const { state, today, deletePlan, leavePlan, selectPlan, renamePlan, archivePlan, refreshPlans, loadPlanDetails } = useMealPlan();
  const [showCreate, setShowCreate] = useState(false);
  const [search, setSearch] = useState('');
  const [showAllArchived, setShowAllArchived] = useState(false);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [sharing, setSharing] = useState<MealPlan | null>(null);
  const [deleting, setDeleting] = useState<MealPlan | null>(null);

  const query = search.trim().toLowerCase();
  const { now, others, archived, archivedCount } = useMemo(() => {
    const matches = (p: MealPlan) => !query || [p.name, p.startDate, p.endDate, p.ownerEmail].some(v => v?.toLowerCase().includes(query));
    const active = state.plans.filter(p => !p.archived);
    const current = currentPlan(active, today);
    const old = state.plans.filter(p => p.archived);
    return {
      now: current && matches(current) ? current : null,
      others: active.filter(p => p !== current && matches(p)),
      archived: old.filter(matches),
      archivedCount: old.length,
    };
  }, [state.plans, today, query]);
  const shownArchived = showAllArchived || query ? archived : archived.slice(0, ARCHIVE_ROWS);

  // Photos and scores need the entries of a plan: load them for what is on screen.
  const missingIds = [now, ...others, ...shownArchived]
    .filter((p): p is MealPlan => !!p && !p.entries && (p.entryCount ?? 0) > 0)
    .map(p => p.id).join(',');
  useEffect(() => {
    if (missingIds) loadPlanDetails(missingIds.split(',').map(Number));
  }, [missingIds, loadPlanDetails]);

  const attempt = async (action: () => Promise<void>, failed: string) => {
    try { await action(); }
    catch (err) { showToast({ text: failed, detail: err instanceof Error ? err.message : undefined }); }
  };

  const setArchived = (plan: MealPlan, value: boolean) => attempt(async () => {
    await archivePlan(plan.id, value);
    showToast({
      text: value ? `„${plan.name}“ archiviert` : `„${plan.name}“ wiederhergestellt`,
      action: { label: 'Rückgängig', onClick: () => { attempt(() => archivePlan(plan.id, !value), 'Das hat nicht geklappt.'); } },
    }, 8000);
  }, value ? 'Der Plan konnte nicht archiviert werden.' : 'Der Plan konnte nicht wiederhergestellt werden.');

  const rename = (plan: MealPlan, name: string | null) => {
    setRenamingId(null);
    const trimmed = name?.trim();
    if (trimmed && trimmed !== plan.name) attempt(() => renamePlan(plan.id, trimmed), 'Der Plan konnte nicht umbenannt werden.');
  };

  const confirmDelete = (plan: MealPlan) => {
    setDeleting(null);
    attempt(() => (plan.isOwner === false ? leavePlan(plan.id) : deletePlan(plan.id)),
      plan.isOwner === false ? 'Du konntest den Plan nicht verlassen.' : 'Der Plan konnte nicht gelöscht werden.');
  };

  const itemProps = (plan: MealPlan): PlanItemProps => {
    const own = plan.isOwner !== false;
    const open = () => { selectPlan(plan.id); onOpenPlan(plan.id, plan.planType); };
    return {
      plan,
      today,
      onOpen: open,
      name: renamingId === plan.id
        ? <RenameField plan={plan} onDone={name => rename(plan, name)} />
        : <button type="button" className="po-name" onClick={e => { e.stopPropagation(); open(); }}>{plan.name}</button>,
      // The menu hangs in a portal, but React still bubbles its clicks to the row.
      menu: (
        <div className="po-menu" onClick={e => e.stopPropagation()}>
          <ActionMenu label={`Aktionen für „${plan.name}“`} items={[
            own && { label: 'Teilen', icon: Share2, onSelect: () => setSharing(plan) },
            own && { label: 'Umbenennen', icon: Pencil, onSelect: () => setRenamingId(plan.id) },
            { label: plan.archived ? 'Wiederherstellen' : 'Archivieren', icon: plan.archived ? ArchiveRestore : Archive, onSelect: () => { setArchived(plan, !plan.archived); } },
            { label: own ? 'Löschen' : 'Verlassen', icon: own ? Trash2 : LogOut, danger: true, separator: true, onSelect: () => setDeleting(plan) },
          ]} />
        </div>
      ),
    };
  };
  const rows = (plans: MealPlan[]) => <ul className="po-list">{plans.map(p => <PlanRow key={p.id} {...itemProps(p)} />)}</ul>;

  return (
    <div className="po">
      <div className="po-head">
        <h2 className="page-title">Essenspläne</h2>
        <div className="search-field">
          <Search size={18} aria-hidden />
          <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Pläne suchen" aria-label="Pläne suchen" enterKeyHint="search" />
          {search && <button type="button" onClick={() => setSearch('')} aria-label="Suche löschen"><X size={16} aria-hidden /></button>}
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}><Plus size={18} aria-hidden /> Neuer Plan</button>
      </div>

      {showCreate && (
        <CreatePlanForm onCancel={() => setShowCreate(false)}
          onCreated={(id, type) => { setShowCreate(false); onOpenPlan(id, type); }} />
      )}

      {state.plans.length === 0 ? !showCreate && (
        <div className="empty-hint">
          <p>Du hast noch keine Essenspläne. Erstelle deinen ersten Plan!</p>
          <button type="button" className="btn btn-primary btn-lg" onClick={() => setShowCreate(true)}><Plus size={18} aria-hidden /> Neuer Plan</button>
        </div>
      ) : (
        <>
          {now && <CurrentPlanCard {...itemProps(now)} />}
          {others.length > 0 && (
            <>
              {now && <h3 className="po-sub">Weitere Pläne</h3>}
              {rows(others)}
            </>
          )}
          {archived.length > 0 && (
            <>
              <h3 className="po-sub">Archiv <small>{archivedCount} {archivedCount === 1 ? 'Plan' : 'Pläne'}</small></h3>
              {rows(shownArchived)}
              {shownArchived.length < archived.length && (
                <button type="button" className="link-btn po-more" onClick={() => setShowAllArchived(true)}>Alle {archived.length} anzeigen</button>
              )}
            </>
          )}
          {query && !now && others.length === 0 && archived.length === 0 && (
            <p className="empty-hint">Kein Plan passt zu „{search.trim()}“.</p>
          )}
        </>
      )}

      {sharing && (
        <ShareDialog planId={sharing.id} collaborators={sharing.collaborators || []} onClose={() => setSharing(null)}
          onCollaboratorRemoved={() => { refreshPlans(); setSharing(null); }} />
      )}
      {deleting && <DeletePlanDialog plan={deleting} onConfirm={() => confirmDelete(deleting)} onClose={() => setDeleting(null)} />}
    </div>
  );
}
