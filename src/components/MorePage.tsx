import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { Calculator, CalendarDays, ChartColumn, ChevronRight, LogOut, Refrigerator, Settings, Users } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AppView } from '../App';
import { useAuth } from '../context/AuthContext';
import { useMealPlan } from '../context/MealPlanContext';

function Row({ icon: Icon, label, detail, onClick }: { icon: LucideIcon; label: string; detail?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}>
      <Icon size={22} aria-hidden />
      <span><strong>{label}</strong>{detail && <small>{detail}</small>}</span>
      <ChevronRight size={18} aria-hidden />
    </button>
  );
}

/** „Mehr“ on the phone: everything without a place in the bottom bar. */
export function MorePage({ onNavigate }: { onNavigate: (view: AppView) => void }) {
  const { user, logout } = useAuth();
  const { state, pantryStaples, freshIngredients, today, nutritionProfile, todayTargets } = useMealPlan();
  const stock = pantryStaples.length + freshIngredients.length;
  const archived = state.plans.filter(p => p.archived).length;

  return (
    <main className="more-page">
      <h2 className="page-title">Mehr</h2>
      <div className="more-group">
        <Row icon={Refrigerator} label="Was kann ich kochen?" detail={stock ? `${stock} ${stock === 1 ? 'Vorrat' : 'Vorräte'} gespeichert` : 'Vorräte eintragen'} onClick={() => onNavigate('cook')} />
        <Row icon={ChartColumn} label="Nährstoff-Bericht" detail={format(parseISO(today), 'MMMM yyyy', { locale: de })} onClick={() => onNavigate('bericht')} />
        <Row icon={CalendarDays} label="Alle Pläne" detail={`${state.plans.length - archived} aktiv${archived ? `, ${archived} im Archiv` : ''}`} onClick={() => onNavigate('overview')} />
      </div>
      <div className="more-group">
        <Row icon={Calculator} label="Ernährungsrechner" detail={nutritionProfile ? `heute ${todayTargets.kcal.toLocaleString('de-DE')} kcal` : 'Ziele berechnen lassen'} onClick={() => onNavigate('calculator')} />
        <Row icon={Settings} label="Einstellungen" detail="Portionen, Kaffee, Rezepte" onClick={() => onNavigate('settings')} />
        {user?.isAdmin && <Row icon={Users} label="Admin" onClick={() => onNavigate('admin')} />}
      </div>
      <div className="more-group">
        <Row icon={LogOut} label="Abmelden" detail={user?.email} onClick={logout} />
      </div>
    </main>
  );
}
