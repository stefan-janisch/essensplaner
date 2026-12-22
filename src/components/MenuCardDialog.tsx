import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import type { MealPlan } from '../types/index.js';
import { loadMenuCard, menuCardCourses, printedCourses, saveMenuCard } from '../utils/menuCard';
import type { MenuCardCourse, MenuCardSettings } from '../utils/menuCard';
import { ModalPortal } from './Modal';
import { SwitchLine } from './SettingsParts';

/** A sprig between two fine lines; `small` closes the card. */
function Ornament({ small }: { small?: boolean }) {
  const leaf = 'M0 0C5-9 16-12 26-8 20 1 9 5 0 0z';
  return (
    <svg className={`menu-card-ornament${small ? ' is-small' : ''}`} viewBox="-150 -22 300 44" aria-hidden>
      <path className="is-line" d={small ? 'M-70 0H-14M14 0H70' : 'M-150 0H-64M64 0H150M-46 0H46'} />
      {small ? <circle r="4" /> : [1, -1].map(side => (
        <g key={side} transform={`scale(${side} 1)`}>
          {[4, 20].map(x => <g key={x}><path d={leaf} transform={`translate(${x} 0) rotate(-14)`} /><path d={leaf} transform={`translate(${x} 0) scale(1 -1) rotate(-14)`} /></g>)}
          <path d="M42 0c6-6 13-6 18 0-5 6-12 6-18 0z" />
        </g>
      ))}
    </svg>
  );
}

/** The page itself. All sizes hang on its width, so the preview and the print look the same. */
function MenuCard({ settings, courses, areaRef, contentRef }: {
  settings: MenuCardSettings;
  courses: MenuCardCourse[];
  areaRef?: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className="menu-card">
      <div className="menu-card-frame" />
      <div className="menu-card-area" ref={areaRef}>
        <div className="menu-card-content" ref={contentRef}>
          <h1>{settings.title.trim() || 'Menü'}</h1>
          {settings.subtitle.trim() && <p className="menu-card-subtitle">{settings.subtitle.trim()}</p>}
          <Ornament />
          {courses.map(course => (
            <section key={course.id}>
              {settings.showLabels && <p className="menu-card-label">{course.label}</p>}
              {course.lines.map(line => line.kind === 'dish'
                ? <h2 key={line.key}>{line.text}</h2>
                : <p key={line.key} className={`menu-card-${line.kind}`}>{line.text}</p>)}
            </section>
          ))}
          <Ornament small />
        </div>
      </div>
    </div>
  );
}

const LARGEST_SCALE = 1.15;
const SMALLEST_SCALE = 0.35;

/**
 * „Menükarte“: the menu typeset on one A4 page, with a preview and the words to change („Klare
 * Rindsuppe (Druckkochtopf)“ is a recipe name, not a line for guests). Printing uses the page itself:
 * a copy of the card sits in the body and is the only thing @media print shows (styles/menu.css).
 */
export function MenuCardDialog({ plan, onClose }: { plan: MealPlan; onClose: () => void }) {
  const { allMealsForActivePlan } = useMealPlan();
  const [settings, setSettings] = useState(() => loadMenuCard(plan));
  const courses = useMemo(() => menuCardCourses(plan, allMealsForActivePlan), [plan, allMealsForActivePlan]);
  const printed = useMemo(() => printedCourses(courses, settings), [courses, settings]);
  const areaRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const printRef = useRef<HTMLDivElement>(null);
  const [fontsReady, setFontsReady] = useState(false);

  const change = (patch: Partial<MenuCardSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveMenuCard(plan.id, next);
  };

  // As large as possible, but always one page: long menus shrink step by step.
  useLayoutEffect(() => {
    const area = areaRef.current, content = contentRef.current;
    if (!area || !content) return;
    let k = LARGEST_SCALE;
    const fits = () => { content.style.setProperty('--k', String(k)); return content.offsetHeight <= area.clientHeight; };
    while (!fits() && k > SMALLEST_SCALE) k = Math.round((k - 0.05) * 100) / 100;
    printRef.current?.style.setProperty('--k', String(k));
  }, [settings, printed, fontsReady]);
  useEffect(() => {
    let mounted = true;
    document.fonts.ready.then(() => { if (mounted) setFontsReady(true); });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The page title becomes the name of the PDF.
  const appTitle = useRef(document.title);
  useEffect(() => {
    const original = appTitle.current;
    const restore = () => { document.title = original; };
    window.addEventListener('afterprint', restore);
    return () => { window.removeEventListener('afterprint', restore); restore(); };
  }, []);
  const print = () => {
    document.title = `Menükarte ${settings.title.trim() || plan.name}`;
    window.print();
  };

  return (
    <>
      <ModalPortal>
        <div className="modal-backdrop is-centered" onClick={onClose}>
          <div className="menu-card-dialog" role="dialog" aria-modal="true" aria-label="Menükarte drucken" onClick={e => e.stopPropagation()}>
            <header>
              <h2>Menükarte</h2>
              <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen"><X size={20} aria-hidden /></button>
            </header>
            <div className="menu-card-body">
              <div className="menu-card-preview">
                <MenuCard settings={settings} courses={printed} areaRef={areaRef} contentRef={contentRef} />
              </div>
              <div className="menu-card-form">
                <label className="set-field">
                  <span>Titel</span>
                  <input className="input" type="text" value={settings.title} onChange={e => change({ title: e.target.value })} />
                </label>
                <label className="set-field">
                  <span>Zeile darunter</span>
                  <input className="input" type="text" value={settings.subtitle} placeholder="z. B. Heiliger Abend, 24. Dezember" onChange={e => change({ subtitle: e.target.value })} />
                </label>
                <SwitchLine label="Namen der Gänge zeigen" checked={settings.showLabels} onChange={showLabels => change({ showLabels })} />
                <SwitchLine label="Getränke zeigen" checked={settings.showDrinks} onChange={showDrinks => change({ showDrinks })} />
                {courses.some(c => c.lines.length > 0)
                  ? <p className="set-hint">Schreib die Gerichte so, wie sie auf der Karte stehen sollen. Leere Zeilen fallen weg, deine Rezepte bleiben unverändert.</p>
                  : <p className="set-hint">In diesem Menü steht noch kein Gericht.</p>}
                {courses.filter(c => c.lines.length > 0).map(course => (
                  <fieldset key={course.id}>
                    <legend>{course.label}</legend>
                    {course.lines.filter(l => settings.showDrinks || l.kind !== 'drink').map(line => (
                      <input key={line.key} className="input" type="text" aria-label={`${course.label}: ${line.text}`} placeholder={`${line.text} (weggelassen)`}
                        value={settings.texts[line.key] ?? line.text} onChange={e => change({ texts: { ...settings.texts, [line.key]: e.target.value } })} />
                    ))}
                  </fieldset>
                ))}
              </div>
            </div>
            <footer>
              <small>Im Druckfenster kannst du die Karte auch als PDF sichern.</small>
              <button type="button" className="btn btn-primary" onClick={print} disabled={printed.length === 0}><Printer size={18} aria-hidden /> Drucken</button>
            </footer>
          </div>
        </div>
      </ModalPortal>
      {createPortal(
        <div className="print-sheet" aria-hidden>
          {/* Only while the card is open: no margins, so browsers leave out address and date. */}
          <style>{'@page { size: A4 portrait; margin: 0; }'}</style>
          <MenuCard settings={settings} courses={printed} contentRef={printRef} />
        </div>,
        document.body,
      )}
    </>
  );
}
