import { BookOpen, CalendarDays, Ellipsis, ShoppingBasket } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AppView } from '../App';

const TABS: { view: AppView; label: string; icon: LucideIcon; views: AppView[] }[] = [
  { view: 'planner', label: 'Plan', icon: CalendarDays, views: ['planner', 'menuplan', 'overview'] },
  { view: 'shopping', label: 'Einkauf', icon: ShoppingBasket, views: ['shopping'] },
  { view: 'recipes', label: 'Rezepte', icon: BookOpen, views: ['recipes'] },
  { view: 'more', label: 'Mehr', icon: Ellipsis, views: ['more', 'cook', 'bericht', 'settings', 'calculator', 'admin'] },
];

/** The phone's navigation: a bar at the bottom, the same on every page (MorePage has the rest). */
export function MobileNav({ currentView, onNavigate }: { currentView: AppView; onNavigate: (view: AppView) => void }) {
  return (
    <nav className="mobile-nav" aria-label="Hauptnavigation">
      {TABS.map(({ view, label, icon: Icon, views }) => (
        <button key={view} type="button" aria-current={views.includes(currentView) ? 'page' : undefined}
          onClick={() => { if (currentView === view) window.scrollTo({ top: 0, behavior: 'smooth' }); onNavigate(view); }}>
          <Icon size={23} aria-hidden />
          {label}
        </button>
      ))}
    </nav>
  );
}
