import { useState } from 'react';
import { DateRange, type RangeKeyDict } from 'react-date-range';
import 'react-date-range/dist/styles.css';
import 'react-date-range/dist/theme/default.css';
import { de } from 'date-fns/locale';
import { format } from 'date-fns';
import { useMealPlan } from '../context/MealPlanContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { formatDateRange } from '../utils/planDates';
import { showToast } from '../utils/toasts';
import type { PlanType } from '../types/index.js';

const isoDate = (d: Date) => format(d, 'yyyy-MM-dd');

/** „Neuer Plan“ on the plans page: weekly plan with a date range, or menu plan without one. */
export function CreatePlanForm({ onCreated, onCancel }: { onCreated: (planId: number, planType: PlanType) => void; onCancel: () => void }) {
  const { createPlan, today } = useMealPlan();
  const isMobile = useIsMobile();
  const [type, setType] = useState<PlanType>('weekly');
  const [name, setName] = useState('');
  // The calendar always needs a range; it counts only once the user has picked one.
  const [range, setRange] = useState({ startDate: new Date(), endDate: new Date() });
  const [picked, setPicked] = useState(false);
  const [creating, setCreating] = useState(false);

  const handleSelect = ({ selection }: RangeKeyDict) => {
    if (!selection.startDate || !selection.endDate) return;
    setRange({ startDate: selection.startDate, endDate: selection.endDate });
    setPicked(true);
  };

  const create = async () => {
    setCreating(true);
    try {
      const id = type === 'menu'
        ? await createPlan(name || `Menü ${format(new Date(), 'dd.MM.yy')}`, null, null, 'menu')
        : await createPlan(name || `Plan ${format(range.startDate, 'dd.MM.yy')}`, range.startDate, range.endDate);
      onCreated(id, type);
    } catch (err) {
      showToast({ text: 'Der Plan konnte nicht erstellt werden.', detail: err instanceof Error ? err.message : undefined });
      setCreating(false);
    }
  };

  return (
    <section className="po-create" aria-label="Neuen Plan erstellen">
      <div className="po-create-head">
        <h3>Neuer Plan</h3>
        <div className="segmented" role="group" aria-label="Art des Plans">
          <button type="button" aria-pressed={type === 'weekly'} onClick={() => setType('weekly')}>Essensplan</button>
          <button type="button" aria-pressed={type === 'menu'} onClick={() => setType('menu')}>Menüplan</button>
        </div>
      </div>
      <div className="po-create-body">
        {type === 'weekly' && (
          <div className="date-range-picker-wrapper">
            <DateRange
              ranges={[{ ...range, key: 'selection' }]}
              onChange={handleSelect}
              locale={de}
              months={isMobile ? 1 : 2}
              direction="horizontal"
              showDateDisplay={false}
              rangeColors={['var(--fill-accent)']}
              color="var(--fill-accent)"
            />
          </div>
        )}
        <div className="po-create-fields">
          <label htmlFor="po-create-name">Name</label>
          <input id="po-create-name" className="input" type="text" value={name} onChange={e => setName(e.target.value)}
            placeholder={type === 'menu' ? 'Menüname (optional)' : 'Planname (optional)'} />
          <p>
            {type === 'menu' ? 'Startet mit 3 Gängen, weitere kannst du im Plan hinzufügen.'
              : picked ? formatDateRange(isoDate(range.startDate), isoDate(range.endDate), today)
                : 'Tippe im Kalender auf den ersten und den letzten Tag.'}
          </p>
          <div className="po-create-actions">
            <button type="button" className="btn btn-primary" onClick={create} disabled={creating || (type === 'weekly' && !picked)}>
              {creating ? 'Wird erstellt …' : 'Erstellen'}
            </button>
            <button type="button" className="btn btn-outline" onClick={onCancel}>Abbrechen</button>
          </div>
        </div>
      </div>
    </section>
  );
}
