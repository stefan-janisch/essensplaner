import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { useMealPlan } from '../context/MealPlanContext';
import type { CalorieBank, CalorieBankDay, CalorieBankSettings as Settings } from '../utils/calorieBank';

const fmt = (n: number) => Math.round(n).toLocaleString('de-DE');
const fmtDay = (date: string) => format(parseISO(date), 'EEEEEE dd.MM.', { locale: de });
const EXAMPLE_KCAL = 1500;

/** What a setting leads to: days with a correction, the last one, and kcal let go. */
function outcomeOf(bank: CalorieBank, cfg: Settings, exampleExtra: number) {
  const rows = bank.plan(cfg.windowDays + cfg.spreadDays + 2, exampleExtra, cfg);
  const paying = rows.filter(r => r.applied > 0);
  return {
    days: paying.length,
    lastDay: paying.length > 0 ? paying[paying.length - 1].date : null,
    expired: Math.round(rows.reduce((sum, r) => sum + r.expired, 0)),
  };
}

/** The projected days worth showing: up to the day after the balance is gone (or let go). */
function visibleDays(rows: CalorieBankDay[]): CalorieBankDay[] {
  const lastActive = rows.reduce((last, r, i) => (r.applied > 0 || r.expired > 0 ? i : last), -1);
  return rows.slice(0, Math.max(1, lastActive + 1));
}

/**
 * „Plan für die nächsten Tage“: how the open balance — or, when nothing is open, an example
 * cheat day — is worked off with the current settings, day by day.
 */
function BankPlan({ bank, bulk, settings }: { bank: CalorieBank; bulk: boolean; settings: Settings }) {
  const example = bank.balance <= 0;
  const rows = visibleDays(bank.plan(settings.windowDays + settings.spreadDays + 2, example ? EXAMPLE_KCAL : 0));
  const sign = bulk ? '+' : '−';
  const paying = rows.filter(r => r.applied > 0);
  const expired = rows.reduce((sum, r) => sum + r.expired, 0);
  const expiredOn = rows.find(r => r.expired > 0)?.date;
  const anyLimited = rows.some(r => r.limited);

  return (
    <details className="calc-bank-plan">
      <summary>{example ? 'So wirken deine Einstellungen (Beispiel)' : 'Plan für die nächsten Tage'}</summary>
      <p className="calc-bank-plan-intro">
        {example
          ? <>Gerade ist nichts offen. Beispiel: gestern {fmt(EXAMPLE_KCAL)} kcal {bulk ? 'zu wenig' : 'über dem Ziel'}.</>
          : <>Angenommen, du triffst jedes Tagesziel. Neue Abweichungen ändern den Plan.</>}
        {paying.length > 0 && <> Ausgleich an {paying.length} {paying.length === 1 ? 'Tag' : 'Tagen'}, letzter Tag {fmtDay(paying[paying.length - 1].date)}</>}
        {expired > 0 && expiredOn && <> Am {fmtDay(expiredOn)} verfallen {fmt(expired)} kcal (älter als {settings.windowDays} Tage).</>}
      </p>
      <table className="calc-bank-plan-table">
        <thead>
          <tr><th>Tag</th><th>Ziel</th><th>Ausgleich</th><th>offen danach</th></tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.date} className={r.applied > 0 ? undefined : 'is-idle'}>
              <td>{fmtDay(r.date)}</td>
              <td title={`normal ${fmt(r.baseKcal)} kcal`}>{fmt(r.targetKcal)}</td>
              <td>
                {r.applied > 0 ? `${sign}${fmt(r.applied)}` : '–'}
                {r.limited && <span className="calc-bank-plan-limited" title={`Untergrenze – geplant ${sign}${fmt(r.planned)}`}> ↧</span>}
              </td>
              <td>
                {fmt(r.balanceAfter)}
                {r.expired > 0 && <span className="calc-bank-plan-expired"> ({fmt(r.expired)} verfallen)</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {anyLimited && bank.floorKcal && (
        <p className="calc-bank-plan-note">↧ begrenzt durch die Untergrenze von {fmt(bank.floorKcal)} kcal (90 % des Grundumsatzes).</p>
      )}
    </details>
  );
}

/** Settings + status of the calorie bank (cheat day compensation), shown under the goal. */
export function CalorieBankSettings() {
  const { calorieBankSettings: s, setCalorieBankSettings, calorieBank, nutritionLogEnabled, setNutritionLogEnabled, nutritionProfile, today } = useMealPlan();
  const bulk = nutritionProfile?.goal === 'bulk';
  const todayCorrection = calorieBank?.correctionFor(today) ?? 0;
  const todayDetail = calorieBank?.detailFor(today);

  // Every option shows what it would lead to — for the open balance, or the example cheat day.
  const exampleExtra = calorieBank && calorieBank.balance <= 0 ? EXAMPLE_KCAL : 0;
  const current = calorieBank ? outcomeOf(calorieBank, s, exampleExtra) : null;
  const select = <K extends 'windowDays' | 'spreadDays' | 'maxPerDay'>(key: K, options: Settings[K][], unit: string) => (
    <select className="input calc-bank-select" value={s[key]}
      onChange={e => setCalorieBankSettings({ [key]: Number(e.target.value) } as Partial<Settings>)}>
      {options.map(o => {
        const out = calorieBank ? outcomeOf(calorieBank, { ...s, [key]: o }, exampleExtra) : null;
        const note = !out ? '' : out.expired > 0 ? ` · ${fmt(out.expired)} verfallen` : ' · ✓';
        return <option key={o} value={o}>{o} {unit}{note}</option>;
      })}
    </select>
  );

  return (
    <div className="calc-bank">
      <label className="settings-field" style={{ flexDirection: 'row', alignItems: 'center', gap: '8px', cursor: 'pointer', marginBottom: 0 }}>
        <input type="checkbox" checked={s.enabled} onChange={e => setCalorieBankSettings({ enabled: e.target.checked })} />
        <span>Cheat-Days ausgleichen</span>
      </label>
      <p className="calc-hint">
        {bulk
          ? 'Isst du an einem Tag deutlich weniger als geplant, bekommen die nächsten Tage etwas mehr – bis die Lücke geschlossen ist.'
          : 'Isst du an einem Tag mehr als geplant, sinkt das Ziel der nächsten Tage etwas – bis der Überschuss abgebaut ist. Protein bleibt gleich.'}
        {' '}Es zählt, was im Plan steht. Tage mit weniger als 2 Mahlzeiten gelten als unvollständig und zählen nicht.
      </p>

      {s.enabled && (
        <>
          {!nutritionLogEnabled && (
            <div className="calc-bank-warning">
              Braucht das Nährwert-Log (Einstellungen → Allgemein).
              <button type="button" className="btn btn-muted btn-sm" onClick={() => setNutritionLogEnabled(true)}>Jetzt aktivieren</button>
            </div>
          )}
          <div className="calc-bank-options">
            <label>Zeitraum {select('windowDays', [14, 28], 'Tage')}</label>
            <label>Ausgleich über {select('spreadDays', [3, 5, 7, 14], 'Tage')}</label>
            <label>höchstens {select('maxPerDay', [200, 300, 400], 'kcal/Tag')}</label>
          </div>
          {current && (calorieBank!.balance > 0 || exampleExtra > 0) && (
            <div className={`calc-bank-outcome${current.expired > 0 ? ' is-warning' : ''}`}>
              {exampleExtra > 0 && <>Beispiel +{fmt(EXAMPLE_KCAL)} kcal: </>}
              {current.expired > 0
                ? <>⚠ Mit diesen Einstellungen verfallen <strong>{fmt(current.expired)} kcal</strong></>
                : <>✓ Mit diesen Einstellungen wird alles ausgeglichen</>}
              {current.lastDay && <> · {current.days} {current.days === 1 ? 'Tag' : 'Tage'}, bis {fmtDay(current.lastDay)}</>}
            </div>
          )}
          {calorieBank && (
            <div className="calc-bank-status">
              {calorieBank.balance > 0 ? (
                <>
                  <span>
                    Offen: <strong>{bulk ? '−' : '+'}{fmt(calorieBank.balance)} kcal</strong>
                    {calorieBank.since && <> seit {format(parseISO(calorieBank.since), 'EEEEEE dd.MM.', { locale: de })}</>}
                    {todayCorrection !== 0 && <> · heute <strong>{todayCorrection > 0 ? '+' : '−'}{fmt(Math.abs(todayCorrection))} kcal</strong></>}
                    {todayDetail?.limited && (
                      <span className="calc-bank-limited">
                        {' '}(begrenzt durch Untergrenze{todayDetail.floorKcal ? ` ${fmt(todayDetail.floorKcal)} kcal` : ''} – {fmt(todayDetail.planned - todayDetail.applied)} kcal bleiben offen)
                      </span>
                    )}
                  </span>
                  <button type="button" className="btn btn-ghost btn-sm"
                    onClick={() => { if (confirm('Offenen Betrag loslassen? Tage bis gestern zählen dann nicht mehr.')) setCalorieBankSettings({ resetAt: today }); }}>
                    Zurücksetzen
                  </button>
                </>
              ) : (
                <span>Nichts offen ✓</span>
              )}
            </div>
          )}
          {calorieBank && <BankPlan bank={calorieBank} bulk={bulk} settings={s} />}
        </>
      )}
    </div>
  );
}
