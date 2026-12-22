import { useState, useEffect, useMemo } from 'react';
import type { CSSProperties } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { api } from '../api/client';
import { buildMonthlyReport } from '../utils/monthlyReport';
import type { NutritionLogEntry, MicroStatus } from '../utils/monthlyReport';
import type { NutrientColor, NutrientStatus } from '../utils/nutritionColors';
import { COLOR_MARK, COLOR_TEXT, MACRO_COLORS } from '../utils/nutritionColors';
import { formatProteinDensity, getScoreColor } from '../utils/nutritionScore';
import { formatValue } from '../utils/displayFormat';
import { TODAY_COUNTS_FROM_HOUR } from '../utils/dayStatus';
import { KCAL_PER_KG, DAYS_PER_MONTH } from '../utils/weightProjection';

const WEEKDAY_LABELS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni',
  'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

const fmtInt = (n: number) => Math.round(n).toLocaleString('de-DE');
const fmtSignedInt = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtInt(Math.abs(n))}`;
const fmtSignedKg = (kg: number) =>
  `${kg > 0.05 ? '+' : kg < -0.05 ? '−' : ''}${Math.abs(kg).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;

function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS_DE[m - 1]} ${y}`;
}
function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const MACRO_RING = [
  { key: 'protein', label: 'Protein', color: MACRO_COLORS.protein, kcalPerG: 4 },
  { key: 'carbs', label: 'Kohlenh.', color: MACRO_COLORS.carbs, kcalPerG: 4 },
  { key: 'fat', label: 'Fett', color: MACRO_COLORS.fat, kcalPerG: 9 },
] as const;
/** Colour of the dot behind a key figure (pages.css, .report-card-num). */
const dot = (color: NutrientColor) => ({ '--dot': COLOR_MARK[color] }) as CSSProperties;

type MacroGrams = { protein: number; carbs: number; fat: number };

/** Share of the macro kcal per macro (0–1). By energy, not grams — fat has 9 kcal/g. */
function kcalShares(g: MacroGrams): Record<keyof MacroGrams, number> {
  const kcal = { protein: g.protein * 4, carbs: g.carbs * 4, fat: g.fat * 9 };
  const total = kcal.protein + kcal.carbs + kcal.fat || 1;
  return { protein: kcal.protein / total, carbs: kcal.carbs / total, fat: kcal.fat / total };
}

function RingSegments({ shares, r, width, opacity = 1 }: { shares: Record<keyof MacroGrams, number>; r: number; width: number; opacity?: number }) {
  const circumference = 2 * Math.PI * r;
  const lengths = MACRO_RING.map(m => shares[m.key] * circumference);
  const starts = lengths.map((_, i) => lengths.slice(0, i).reduce((a, b) => a + b, 0));
  return (
    <>
      {MACRO_RING.map((m, i) => (
        <circle key={m.key} cx={50} cy={50} r={r} fill="none" stroke={m.color} strokeWidth={width} opacity={opacity}
          strokeDasharray={`${lengths[i]} ${circumference - lengths[i]}`} strokeDashoffset={-starts[i]} transform="rotate(-90 50 50)" />
      ))}
    </>
  );
}

/** Outer ring: actual split of the macro kcal; inner ring: the split the day targets aim for. */
function MacroRing({ actual, target }: { actual: MacroGrams; target: MacroGrams }) {
  if (actual.protein + actual.carbs + actual.fat === 0) return null;
  const ist = kcalShares(actual);
  const soll = kcalShares(target);
  const pct = (x: number) => Math.round(x * 100);
  return (
    <div className="report-ring">
      <svg viewBox="0 0 100 100" className="macro-donut" role="img"
        aria-label={`Makroverteilung: ${MACRO_RING.map(m => `${m.label} ${pct(ist[m.key])} % (Ziel ${pct(soll[m.key])} %)`).join(', ')}`}>
        <RingSegments shares={ist} r={42} width={12} />
        <RingSegments shares={soll} r={29} width={7} opacity={0.55} />
      </svg>
      <table className="report-ring-table">
        <thead>
          <tr><th /><th>Ist</th><th>Ziel</th></tr>
        </thead>
        <tbody>
          {MACRO_RING.map(m => {
            const diff = pct(ist[m.key]) - pct(soll[m.key]);
            return (
              <tr key={m.key}>
                <td><i style={{ background: m.color }} />{m.label}</td>
                <td>
                  <strong>{pct(ist[m.key])} %</strong>
                  {Math.abs(diff) >= 3 && (
                    <span className={`report-ring-diff${Math.abs(diff) >= 8 ? ' is-big' : ''}`} title="Prozentpunkte gegenüber dem Ziel">
                      {diff > 0 ? '+' : '−'}{Math.abs(diff)}
                    </span>
                  )}
                </td>
                <td>{pct(soll[m.key])} %</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="report-ring-hint">Anteil an den Kalorien · außen Ist, innen Ziel</div>
    </div>
  );
}

/** Bars run to 150 % with a marker at the target, so an overshoot is visible instead of capped. */
const BAR_SCALE = 150;

function Bar({ label, actual, target, percent, color, unit, supplemented }:
  { label: string; actual: number; target: number; percent: number; color: string; unit: string; supplemented?: boolean }) {
  const width = (Math.min(BAR_SCALE, Math.max(0, percent)) / BAR_SCALE) * 100;
  return (
    <div className="report-bar-row" title={supplemented ? 'Supplementiert — wird nicht als Mangel gewertet' : undefined}>
      <span className="report-bar-label">{label}{supplemented && <span className="report-supplement-tag">ergänzt</span>}</span>
      <div className="report-bar-track">
        <div className="report-bar-fill" style={{ width: `${width}%`, background: supplemented ? COLOR_MARK.gray : COLOR_MARK[color as keyof typeof COLOR_MARK] }} />
        <div className="report-bar-target-mark" style={{ left: `${(100 / BAR_SCALE) * 100}%` }} aria-hidden />
        {percent > BAR_SCALE && <span className="report-bar-overflow" aria-hidden>›</span>}
      </div>
      <span className="report-bar-value">
        <span className="report-bar-abs">{formatValue(actual)} von {formatValue(target)}{unit && ` ${unit}`}</span> <strong>{percent} %</strong>
      </span>
    </div>
  );
}

export function MonthlyNutritionReport({ month: initialMonth }: { month?: string }) {
  const { nutritionProfile, nutritionTargets, nutritionLogEnabled, activity, sport, today } = useMealPlan();
  const [month, setMonth] = useState(initialMonth || currentMonth());
  const [months, setMonths] = useState<string[]>([]);
  const [logs, setLogs] = useState<NutritionLogEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => { if (initialMonth) setMonth(initialMonth); }, [initialMonth]);

  useEffect(() => {
    const load = async () => {
      try { setMonths(await api.get<string[]>('/api/nutrition-logs/months')); }
      catch { setMonths([]); }
    };
    load();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const rows = await api.get<NutritionLogEntry[]>(`/api/nutrition-logs?month=${month}`);
        if (!cancelled) setLogs(rows);
      } catch {
        if (!cancelled) setLogs([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [month]);

  // Today is still being eaten: it joins the report only from TODAY_COUNTS_FROM_HOUR (local time).
  // A timer re-renders at that hour so an open report picks the day up without a reload.
  const [todayCounts, setTodayCounts] = useState(() => new Date().getHours() >= TODAY_COUNTS_FROM_HOUR);
  useEffect(() => {
    if (todayCounts) return;
    const at = new Date();
    at.setHours(TODAY_COUNTS_FROM_HOUR, 0, 0, 0);
    const timer = setTimeout(() => setTodayCounts(true), Math.max(0, at.getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [todayCounts]);
  const reportLogs = useMemo(
    () => (todayCounts ? logs : logs.filter(l => l.date !== today)),
    [logs, todayCounts, today],
  );
  const todayPending = !todayCounts && today.startsWith(month) && logs.some(l => l.date === today && l.mealType !== 'drinks');

  const report = useMemo(
    () => buildMonthlyReport(reportLogs, nutritionProfile, nutritionTargets, month, activity, sport),
    [reportLogs, nutritionProfile, nutritionTargets, month, activity, sport],
  );

  const isCurrent = month === currentMonth();

  return (
    <div className="report-view">
      <div className="report-header">
        <h2 className="page-title">Nährstoff-Bericht</h2>
        <div className="report-month-nav">
          <button type="button" className="icon-btn" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Vorheriger Monat" title="Vorheriger Monat"><ChevronLeft size={20} aria-hidden /></button>
          <select className="input report-month-select" aria-label="Monat" value={month} onChange={e => setMonth(e.target.value)}>
            {(months.includes(month) ? months : [month, ...months]).map(m => (
              <option key={m} value={m}>{monthLabel(m)}</option>
            ))}
          </select>
          <button type="button" className="icon-btn" onClick={() => setMonth(shiftMonth(month, 1))} disabled={isCurrent} aria-label="Nächster Monat" title="Nächster Monat"><ChevronRight size={20} aria-hidden /></button>
        </div>
      </div>

      {!nutritionLogEnabled && (
        <div className="report-banner">
          Das Nährwert-Log ist deaktiviert. Aktiviere es in den <strong>Einstellungen</strong>, damit abgehakte Mahlzeiten erfasst werden.
        </div>
      )}

      {loading ? (
        <p className="report-muted">Lädt…</p>
      ) : report.daysWithData === 0 ? (
        <div className="report-empty">
          <p>Für {monthLabel(month)} liegen noch keine geplanten Mahlzeiten vor.</p>
          <p className="report-muted">
            {todayPending
              ? `Heute zählt ab ${TODAY_COUNTS_FROM_HOUR}:00 Uhr mit.`
              : 'Alle Mahlzeiten in deinen Plänen werden automatisch erfasst – der laufende Tag ab 20:00 Uhr.'}
          </p>
        </div>
      ) : (
        <>
          <div className="report-lead">
            {/* The month at a glance */}
            <section className="report-section">
              <h3>Tagesübersicht</h3>
              <div className="report-heatmap">
                {WEEKDAY_LABELS.map(d => <div key={d} className="report-heat-weekday">{d}</div>)}
                {/* Calendar layout, one row per week: blanks before the 1st up to its weekday (Mo = 0). */}
                {report.heatmap.length > 0 && Array.from(
                  { length: (new Date(report.heatmap[0].date).getUTCDay() + 6) % 7 },
                  (_, i) => <div key={`blank-${i}`} />,
                )}
                {report.heatmap.map(h => (
                  <div key={h.date} className={`report-heat-cell is-${h.color}`}
                    title={h.score !== null ? `${h.date} · Tages-Score ${h.score}` : `${h.date} · keine Daten`}>
                    {Number(h.date.slice(-2))}
                  </div>
                ))}
              </div>
              <div className="report-heat-legend">
                <span><i className="is-green" />Score ≥ 70</span>
                <span><i className="is-yellow" />Score 40–69</span>
                <span><i className="is-red" />Score &lt; 40</span>
              </div>
            </section>

            {/* Key figures */}
            <div className="report-cards">
              <div className="report-card" title="Durchschnitt der Tages-Scores aller geloggten Tage">
                <div className="report-card-num" style={report.avgScore !== null ? dot(getScoreColor(report.avgScore)) : undefined}>
                  {report.avgScore ?? '–'}
                </div>
                <div className="report-card-label">Ø Tages-Score</div>
                <div className="report-card-meta">aus {report.daysWithData} von {report.daysInMonth} Tagen</div>
              </div>
              {report.energy ? (
                <>
                  <div className="report-card"
                    title={`Ø Zufuhr ${fmtInt(report.energy.avgIntake)} kcal − Ø Verbrauch ${fmtInt(report.energy.avgBurn)} kcal (Apple Health, Trainings bzw. Profil – wie die Tagesziele)`}>
                    <div className="report-card-num" style={dot(report.energy.color)}>
                      {fmtSignedInt(report.energy.balance)}<span className="report-card-sub">kcal/Tag</span>
                    </div>
                    <div className="report-card-label">{report.energy.balance <= 0 ? 'Ø Kaloriendefizit' : 'Ø Kalorienüberschuss'}</div>
                    {report.energy.planned !== 0 && (
                      <div className="report-card-meta">geplant {fmtSignedInt(report.energy.planned)}</div>
                    )}
                  </div>
                  <div className="report-card" title={`Modellrechnung: ${KCAL_PER_KG.toLocaleString('de-DE')} kcal ≈ 1 kg, ${DAYS_PER_MONTH} Tage – hochgerechnet aus den geloggten Tagen`}>
                    <div className="report-card-num" style={dot(report.energy.color)}>
                      {fmtSignedKg(report.energy.kgPerMonth)}<span className="report-card-sub">kg</span>
                    </div>
                    <div className="report-card-label">Prognose pro Monat</div>
                    <div className="report-card-meta">bei diesem Schnitt</div>
                  </div>
                </>
              ) : (
                <>
                  <div className="report-card">
                    <div className="report-card-num">{report.loggedMeals}</div>
                    <div className="report-card-label">geloggte Mahlzeiten</div>
                  </div>
                  <div className="report-card">
                    <div className="report-card-num">{Math.round(report.microCoverage * 100)} %</div>
                    <div className="report-card-label">mit Mikro-Daten</div>
                  </div>
                </>
              )}
              <div className="report-card" title="Durchschnittliches Protein pro 100 kcal an den geloggten Tagen">
                <div className="report-card-num" style={dot(report.proteinDensity >= report.targetProteinDensity ? 'green' : 'yellow')}>
                  {formatProteinDensity(report.proteinDensity)}
                </div>
                <div className="report-card-label">g Protein/100 kcal</div>
                <div className="report-card-meta">nötig ≥ {formatProteinDensity(report.targetProteinDensity)}</div>
              </div>
            </div>
          </div>
          <p className="report-muted report-note">
            Durchschnitt pro <strong>geloggtem Tag</strong> – nicht über alle Kalendertage. So verzerren ungeloggte Tage die Werte nicht.
            {todayPending && <> Heute zählt erst ab {TODAY_COUNTS_FROM_HOUR}:00 Uhr mit.</>}
          </p>

          {/* Deficiencies */}
          <section className="report-section">
            <h3>Mögliche Mängel</h3>
            {report.deficiencies.length === 0 ? (
              <p className="report-muted">Keine auffälligen Mängel{report.microDataSufficient ? '' : ' (Mikros wegen geringer Datenabdeckung ausgenommen)'}.</p>
            ) : (
              <ul className="report-deficiencies">
                {report.deficiencies.map(d => (
                  <li key={d.key}>
                    <span className="report-def-name">{d.label}</span>
                    <span className="report-def-pct" style={{ color: COLOR_TEXT.red }}>{d.percent} % des Ziels</span>
                    {d.hint && <span className="report-def-hint">{d.hint}</span>}
                    {report.topFoods[d.key]?.length ? (
                      <span className="report-def-top">Top-Quellen: {report.topFoods[d.key].map(f => f.name).join(', ')}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Macros + donut */}
          <section className="report-section">
            <h3>Makronährstoffe (Ø/Tag vs. Ziel)</h3>
            <div className="report-macro-grid">
              <div className="report-bars">
                {report.macros.map((s: NutrientStatus) => (
                  <Bar key={s.key} label={s.label} actual={s.actual} target={s.target} percent={s.percent} color={s.color} unit={s.key === 'kcal' ? '' : 'g'} />
                ))}
                <div className="report-bars-legend">Strich = Ziel (100 %), Balken reichen bis 150 %. Kalorien grün bei 90–110 % – dein Tagesziel enthält das Defizit schon.</div>
              </div>
              <MacroRing actual={report.donut} target={report.donutTarget} />
            </div>
          </section>

          {/* Micros */}
          <section className="report-section">
            <h3>Mikronährstoffe (Ø/Tag vs. Referenz)</h3>
            {!report.microDataSufficient && (
              <div className="report-banner report-banner-warn">
                Nur {Math.round(report.microCoverage * 100)} % der Mahlzeiten haben Mikrodaten – die Mikrowerte sind untererfasst und werden nicht als Mängel gewertet. Tipp: Mikro-Backfill ausführen.
              </div>
            )}
            <div className={`report-bars report-micro-bars${report.microDataSufficient ? '' : ' report-dimmed'}`}>
              {report.micros.map((m: MicroStatus) => (
                <Bar key={m.key} label={m.label} actual={m.actual} target={m.target} percent={m.percent} color={m.color} unit={m.unit} supplemented={m.supplemented} />
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
