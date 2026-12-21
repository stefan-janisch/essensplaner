import { addMinute, formatCountdown, secondsLeft, setDockOpen, stopTimer, useKitchenTimers } from '../utils/kitchenTimers';

/** Floating list of the running kitchen timers, above every view and dialog (mounted in App). */
export function TimerDock() {
  const { timers, now, openDock } = useKitchenTimers();
  if (!timers.length) return null;
  const sorted = [...timers].sort((a, b) => secondsLeft(a, now) - secondsLeft(b, now));
  const next = sorted[0];
  const anyRinging = sorted.some(t => t.ringing);

  return (
    <div className={`timer-dock${anyRinging ? ' is-ringing' : ''}`}>
      {openDock && (
        <ul className="timer-dock-list">
          {sorted.map(t => (
            <li key={t.id} className={t.ringing ? 'is-ringing' : undefined}>
              <div className="timer-dock-text">
                <strong>{t.recipe}</strong>
                <span>{[t.step, t.label].filter(Boolean).join(' · ')}</span>
              </div>
              <span className="timer-dock-time">{t.ringing ? 'fertig' : formatCountdown(secondsLeft(t, now))}</span>
              <button type="button" onClick={() => addMinute(t.id)} aria-label={`Eine Minute mehr: ${t.label}`}>+1 Min.</button>
              <button type="button" className="is-stop" onClick={() => stopTimer(t.id)}
                aria-label={`${t.ringing ? 'Alarm beenden' : 'Timer stoppen'}: ${t.label}`}>
                {t.ringing ? 'OK' : 'Stopp'}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="timer-dock-pill" aria-expanded={openDock} onClick={() => setDockOpen(!openDock)}>
        <span aria-hidden="true">⏲</span>
        {timers.length > 1 && <span>{timers.length} Timer</span>}
        <span className="timer-dock-next">{next.ringing ? 'fertig' : formatCountdown(secondsLeft(next, now))}</span>
        <span aria-hidden="true">{openDock ? '▾' : '▴'}</span>
      </button>
      <span className="visually-hidden" role="status">
        {anyRinging ? `Timer fertig: ${sorted.filter(t => t.ringing).map(t => [t.recipe, t.step].filter(Boolean).join(', ')).join('; ')}` : ''}
      </span>
    </div>
  );
}
