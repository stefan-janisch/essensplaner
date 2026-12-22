import { useState } from 'react';
import { format, parseISO, differenceInCalendarDays } from 'date-fns';
import { useMealPlan } from '../context/MealPlanContext';
import { showToast } from '../utils/toasts';
import { API_URL } from '../api/client.js';
import { calculateNutrition, getDayEnergy } from '../utils/nutritionCalculator';
import { nextDateForWeekday, MIN_SAMPLES, MIN_VALID_KCAL, WINDOW_DAYS, TEF } from '../utils/activityModel';
import type { WeekdayKey } from '../utils/activityModel';
import type { NutritionProfile } from '../types/index.js';
import { ConfirmDialog } from './ConfirmDialog';
import { SwitchLine } from './SettingsParts';

const DAYS: { key: WeekdayKey; label: string }[] = [
  { key: 'mon', label: 'Mo' }, { key: 'tue', label: 'Di' }, { key: 'wed', label: 'Mi' },
  { key: 'thu', label: 'Do' }, { key: 'fri', label: 'Fr' }, { key: 'sat', label: 'Sa' }, { key: 'sun', label: 'So' },
];
const INGEST_URL = `${API_URL}/api/activity/ingest`;
/** Warn when the Shortcut has not delivered for longer than this. */
const STALE_DAYS = 2;

const fmtKcal = (n: number) => Math.round(n).toLocaleString('de-DE');

export function CopyButton({ text, label = 'Kopieren', className = 'btn btn-ghost btn-sm' }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  return (
    <button type="button" className={className} onClick={copy}>
      {copied ? 'Kopiert ✓' : label}
    </button>
  );
}

/** Weekday averages and the day expenditure/target they lead to, as the plan uses them. */
function WeekdayTable({ profile }: { profile: NutritionProfile }) {
  const { activity } = useMealPlan();
  if (!activity) return null;
  const bmr = calculateNutrition(profile).bmr;

  return (
    <>
      <table className="health-week-table">
        <thead>
          <tr>
            <th>Tag</th>
            <th>Ø aktiv</th>
            <th>Umsatz</th>
            <th>Ziel</th>
          </tr>
        </thead>
        <tbody>
          {DAYS.map(({ key, label }) => {
            const avg = activity.weekdayAvg[key];
            const energy = getDayEnergy(profile, nextDateForWeekday(activity.today, key), activity);
            const measured = energy.source !== 'profile';
            return (
              <tr key={key} className={measured ? undefined : 'health-week-fallback'}>
                <td>{label}</td>
                <td>
                  {avg ? `${fmtKcal(avg.avg)} kcal` : '–'}
                  <span className="health-muted"> ({avg?.n ?? 0})</span>
                </td>
                <td>{fmtKcal(energy.tdee)} kcal</td>
                <td>
                  <strong>{fmtKcal(energy.targetKcal)} kcal</strong>
                  {!measured && <span className="health-muted"> Profil</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="set-hint">
        Umsatz = Grundumsatz {fmtKcal(bmr)} kcal × {(1 + TEF).toLocaleString('de-DE')} (Verdauung) + Ø aktive kcal × {Math.round(activity.factor * 100)} %.
        Ø über die letzten {WINDOW_DAYS / 7} Wochen (in Klammern: Anzahl Messtage); unter {MIN_SAMPLES} Werten gilt die
        Schätzung aus dem Ernährungsprofil („Profil“). Vergangene Tage mit Messwert nutzen den echten Tageswert;
        Tage unter {MIN_VALID_KCAL} kcal gelten als „Watch nicht getragen“ und zählen nicht.
      </p>
    </>
  );
}

/** What cannot be undone here asks first. */
const QUESTIONS = {
  token: { title: 'Neuen Token erzeugen?', text: 'Der bisherige funktioniert dann nicht mehr, du musst den Kurzbefehl anpassen.', confirm: 'Neu erzeugen' },
  revoke: { title: 'Token widerrufen?', text: 'Der Kurzbefehl kann dann keine Daten mehr senden.', confirm: 'Widerrufen' },
  clear: { title: 'Messwerte löschen?', text: 'Alle gespeicherten Aktivitätstage werden gelöscht.', confirm: 'Löschen' },
} as const;

/** Apple Health section of the nutrition calculator; `profile` is the one being edited there. */
export function AppleHealthSettings({ profile }: { profile: NutritionProfile }) {
  const {
    healthEnabled, setHealthEnabled, healthActiveFactor, setHealthActiveFactor,
    healthTokenSet, createHealthToken, revokeHealthToken, activityDays, activityLastReceivedAt, clearActivity,
    flexibleSportEnabled,
  } = useMealPlan();
  const [factorPct, setFactorPct] = useState(Math.round(healthActiveFactor * 100));
  const [newToken, setNewToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<keyof typeof QUESTIONS | null>(null);

  const commitFactor = () => {
    if (factorPct !== Math.round(healthActiveFactor * 100)) setHealthActiveFactor(factorPct / 100);
  };

  const run = async (action: () => Promise<void>) => {
    setAsking(null);
    setBusy(true);
    try {
      await action();
    } catch {
      showToast({ text: 'Das hat nicht geklappt. Bitte versuch es noch einmal.' });
    } finally {
      setBusy(false);
    }
  };
  const actions: Record<keyof typeof QUESTIONS, () => Promise<void>> = {
    token: async () => setNewToken(await createHealthToken()),
    revoke: async () => { await revokeHealthToken(); setNewToken(null); },
    clear: clearActivity,
  };

  const lastReceived = activityLastReceivedAt ? new Date(activityLastReceivedAt) : null;
  const lastDay = activityDays.length > 0 ? activityDays[activityDays.length - 1].date : null;
  const stale = !lastReceived || differenceInCalendarDays(new Date(), lastReceived) > STALE_DAYS;

  return (
    <>
      <SwitchLine label="Gemessene Bewegung nutzen" checked={healthEnabled} onChange={setHealthEnabled} />
      <p className="set-hint">
        {flexibleSportEnabled
          ? 'Vergangene Tage zählen mit dem gemessenen Verbrauch. Heute und kommende Tage bleiben bei Grundbedarf und eingetragenen Trainings.'
          : 'Vergangene Tage zählen mit dem gemessenen Verbrauch, heute und kommende Tage mit dem Durchschnitt des Wochentags.'}
        {' '}Die Daten sendet ein Kurzbefehl am iPhone.
      </p>

      {healthEnabled && (
        <>
          <label className="set-range">
            <span><span>Angerechnet</span><b>{factorPct} %</b></span>
            <input
              type="range" min="50" max="100" step="5" value={factorPct}
              onChange={e => setFactorPct(Number(e.target.value))}
              onPointerUp={commitFactor} onKeyUp={commitFactor} onBlur={commitFactor}
            />
          </label>
          <p className="set-hint">Die Uhr schätzt oft zu hoch. Unter 100 % bleibt ein geplantes Defizit sicherer.</p>

          <p className={`set-status${stale ? ' is-warning' : ''}`}>
            {lastReceived ? (
              <>
                Zuletzt empfangen am {format(lastReceived, 'dd.MM.yyyy, HH:mm')} Uhr.
                {lastDay && <> Neuester Tag: {format(parseISO(lastDay), 'dd.MM.')}, {activityDays.length} Tage gespeichert.</>}
                {stale && ' Seit über 2 Tagen kam nichts. Läuft der Kurzbefehl noch?'}
              </>
            ) : 'Noch keine Daten empfangen.'}
          </p>

          {!flexibleSportEnabled && (
            <details className="set-details">
              <summary>Ø pro Wochentag</summary>
              <WeekdayTable profile={profile} />
            </details>
          )}

          <details className="set-details" open={!healthTokenSet || activityDays.length === 0}>
            <summary>Verbindung und Kurzbefehl{healthTokenSet ? '' : ' (noch nicht eingerichtet)'}</summary>
          <div className="health-token-row">
            <button className="btn btn-muted btn-sm" onClick={() => (healthTokenSet ? setAsking('token') : run(actions.token))} disabled={busy}>
              {healthTokenSet ? 'Neuen Token erzeugen' : 'Token erzeugen'}
            </button>
            {healthTokenSet && (
              <button className="btn btn-ghost btn-sm" onClick={() => setAsking('revoke')} disabled={busy}>Widerrufen</button>
            )}
            {healthTokenSet && !newToken && <span className="health-muted">Token aktiv</span>}
          </div>
          {newToken && (
            <div className="health-token">
              <code>{newToken}</code>
              <CopyButton text={newToken} />
              <p className="set-hint">
                Nur jetzt sichtbar – gleich in den Kurzbefehl übernehmen.
              </p>
            </div>
          )}

          <details className="set-details">
            <summary>Anleitung: Kurzbefehl einrichten</summary>
            <ol>
              <li>
                Kurzbefehle-App → neuer Kurzbefehl. Aktion <b>„Health-Samples suchen“</b>: Typ <i>Aktive Energie</i>,
                Filter <i>Startdatum ist in den letzten 7 Tagen</i>, <b>Gruppieren nach: Tag</b>, Einheit kcal.
              </li>
              <li>
                <b>„Wiederholen mit jedem“</b> Objekt in den Health-Samples, darin nacheinander:
                <ol type="a">
                  <li><b>„Details von Health-Samples abrufen“</b>: <i>Startdatum</i> vom Wiederholungsobjekt</li>
                  <li><b>„Datum formatieren“</b>: Datumsformat <i>Eigenes</i>, Format <code>yyyy-MM-dd</code></li>
                  <li><b>„Details von Health-Samples abrufen“</b>: <i>Wert</i> vom Wiederholungsobjekt</li>
                  <li>
                    <b>„Inhalte von URL abrufen“</b>:
                    <div className="health-copy-line"><code>{INGEST_URL}</code><CopyButton text={INGEST_URL} /></div>
                    Methode <i>POST</i>, Header <code>Authorization</code> = <code>Bearer {newToken ?? '<dein Token>'}</code>,
                    Hauptteil <i>JSON</i> mit zwei Feldern: <code>date</code> = <i>Formatiertes Datum</i> (aus b),
                    <code>activeKcal</code> = <i>Details von Health-Samples</i> aus c – nicht die aus a.
                  </li>
                </ol>
                Ein Wörterbuch oder eigene Variablen braucht es nicht; jeder Tag wird einzeln gesendet.
              </li>
              <li>
                Einmal ausführen – jede Anfrage sollte <code>{'{"ok":true,"saved":1}'}</code> liefern, und oben erscheint „Letzter Empfang“.
              </li>
              <li>
                Automationen → <b>Tageszeit, täglich</b>, <i>Sofort ausführen</i> – am besten mehrmals, z. B. 7:00, 13:00 und 23:50.
                Bei gesperrtem iPhone sind Health-Daten nicht lesbar; jeder erfolgreiche Lauf holt die letzten 7 Tage nach.
                Der laufende Tag zählt nie – erst ab dem nächsten Tag mit seinem Endwert.
              </li>
            </ol>
          </details>

          {activityDays.length > 0 && (
            <button className="btn btn-ghost btn-sm" onClick={() => setAsking('clear')} disabled={busy}>
              Messwerte löschen
            </button>
          )}
          </details>
        </>
      )}
      {asking && (
        <ConfirmDialog title={QUESTIONS[asking].title} confirmLabel={QUESTIONS[asking].confirm}
          onConfirm={() => run(actions[asking])} onClose={() => setAsking(null)}>
          {QUESTIONS[asking].text}
        </ConfirmDialog>
      )}
    </>
  );
}
