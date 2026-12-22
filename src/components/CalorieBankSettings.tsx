import { useState } from 'react';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { useMealPlan } from '../context/MealPlanContext';
import { Choice, SwitchLine } from './SettingsParts';
import { ConfirmDialog } from './ConfirmDialog';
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
    <details className="set-details">
      <summary>{example ? 'So wirken deine Einstellungen (Beispiel)' : 'Plan für die nächsten Tage'}</summary>
      <p className="set-hint">
        {example
          ? <>Beispiel: gestern {fmt(EXAMPLE_KCAL)} kcal {bulk ? 'zu wenig' : 'über dem Ziel'}.</>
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
        <p className="set-hint">↧ begrenzt durch die Untergrenze von {fmt(bank.floorKcal)} kcal (90 % des Grundumsatzes).</p>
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

  const [confirmReset, setConfirmReset] = useState(false);

  // What the settings lead to — for the open balance, or the example cheat day.
  const exampleExtra = calorieBank && calorieBank.balance <= 0 ? EXAMPLE_KCAL : 0;
  const current = calorieBank ? outcomeOf(calorieBank, s, exampleExtra) : null;

  return (
    <>
      <SwitchLine label={bulk ? 'An den nächsten Tagen nachholen' : 'An den nächsten Tagen einsparen'} checked={s.enabled} onChange={enabled => setCalorieBankSettings({ enabled })} />
      <p className="set-hint">
        {bulk
          ? 'Isst du an einem Tag deutlich weniger als geplant, bekommen die nächsten Tage etwas mehr, bis die Lücke geschlossen ist.'
          : 'Isst du an einem Tag mehr als geplant, sinkt das Ziel der nächsten Tage etwas, bis der Überschuss abgebaut ist. Protein bleibt gleich.'}
        {' '}Es zählt, was im Plan steht. Tage mit weniger als 2 Mahlzeiten zählen nicht.
      </p>

      {s.enabled && (
        <>
          {!nutritionLogEnabled && (
            <div className="set-status is-warning">
              Dafür muss die App deine Nährwerte mitschreiben.
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setNutritionLogEnabled(true)}>Jetzt einschalten</button>
            </div>
          )}
          <Choice label="Verteilt auf" value={s.spreadDays} options={([3, 5, 7, 14] as const).map(d => ({ value: d as Settings['spreadDays'], label: `${d} Tage` }))}
            onChange={spreadDays => setCalorieBankSettings({ spreadDays })} />
          <Choice label="Höchstens am Tag" value={s.maxPerDay} options={([200, 300, 400] as const).map(k => ({ value: k as Settings['maxPerDay'], label: `${k} kcal` }))}
            onChange={maxPerDay => setCalorieBankSettings({ maxPerDay })} />
          <Choice label="Berücksichtigt werden die letzten" value={s.windowDays} options={([14, 28] as const).map(d => ({ value: d as Settings['windowDays'], label: `${d} Tage` }))}
            onChange={windowDays => setCalorieBankSettings({ windowDays })} />
          {current && (calorieBank!.balance > 0 || exampleExtra > 0) && (
            <p className={`set-status${current.expired > 0 ? ' is-warning' : ''}`}>
              {exampleExtra > 0 && <>Beispiel mit {fmt(EXAMPLE_KCAL)} kcal {bulk ? 'zu wenig' : 'zu viel'}: </>}
              {current.expired > 0 ? <>So verfallen <b>{fmt(current.expired)} kcal</b>.</> : <>Alles wird ausgeglichen</>}
              {current.expired <= 0 && (current.lastDay ? <>, an {current.days} {current.days === 1 ? 'Tag' : 'Tagen'} bis {fmtDay(current.lastDay)}</> : '.')}
            </p>
          )}
          {calorieBank && calorieBank.balance > 0 && (
            <div className="set-status">
              <span>
                Offen: <b>{bulk ? '−' : '+'}{fmt(calorieBank.balance)} kcal</b>
                {calorieBank.since && <> seit {fmtDay(calorieBank.since)}</>}
                {todayCorrection !== 0 && <>, heute <b>{todayCorrection > 0 ? '+' : '−'}{fmt(Math.abs(todayCorrection))} kcal</b></>}
                {todayDetail?.limited && (
                  <> (begrenzt durch die Untergrenze{todayDetail.floorKcal ? ` von ${fmt(todayDetail.floorKcal)} kcal` : ''}, {fmt(todayDetail.planned - todayDetail.applied)} kcal bleiben offen)</>
                )}
              </span>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setConfirmReset(true)}>Zurücksetzen</button>
            </div>
          )}
          {calorieBank && calorieBank.balance <= 0 && <p className="set-hint">Gerade ist nichts offen.</p>}
          {calorieBank && <BankPlan bank={calorieBank} bulk={bulk} settings={s} />}
        </>
      )}
      {confirmReset && (
        <ConfirmDialog title="Offenen Betrag loslassen?" confirmLabel="Zurücksetzen" onClose={() => setConfirmReset(false)}
          onConfirm={() => { setConfirmReset(false); setCalorieBankSettings({ resetAt: today }); }}>
          Die Tage bis gestern zählen dann nicht mehr für den Ausgleich.
        </ConfirmDialog>
      )}
    </>
  );
}
