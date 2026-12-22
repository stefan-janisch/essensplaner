import { useState } from 'react';
import type { FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext.js';
import plate from '../assets/plate.svg';
import { Choice } from './SettingsParts';

/** Sign in or create an account; what the app is stands beside it (phone: above). */
export function AuthForm() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const registering = mode === 'register';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (registering) setSuccessMessage(await register(email, password));
      else await login(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ein Fehler ist aufgetreten');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="auth">
      <div className="auth-picture">
        <h1>Essensplaner</h1>
        <p>Woche planen, Einkaufsliste erstellen, Nährwerte im Blick behalten.</p>
        <img src={plate} alt="" />
      </div>
      <div className="auth-side">
        {successMessage ? (
          <div className="auth-form">
            <p role="status">{successMessage}</p>
            <button type="button" className="btn btn-primary" onClick={() => { setSuccessMessage(''); setMode('login'); setError(''); }}>
              Zur Anmeldung
            </button>
          </div>
        ) : (
          <form className="auth-form" onSubmit={handleSubmit}>
            <Choice label="Anmelden oder registrieren" hideLabel value={mode} onChange={v => { setMode(v); setError(''); }}
              options={[{ value: 'login', label: 'Anmelden' }, { value: 'register', label: 'Registrieren' }]} />
            <label className="set-field">
              <span>E-Mail</span>
              <input className="input" type="email" name="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email" />
            </label>
            <div className="set-field">
              <label htmlFor="password">Passwort</label>
              <span className="auth-password">
                <input id="password" name="password" className="input" type={showPassword ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)}
                  required minLength={8} autoComplete={registering ? 'new-password' : 'current-password'} aria-describedby={registering ? 'password-hint' : undefined} />
                <button type="button" className="icon-btn" onClick={() => setShowPassword(v => !v)} aria-pressed={showPassword} aria-label="Passwort anzeigen" title={showPassword ? 'Passwort verbergen' : 'Passwort anzeigen'}>
                  {showPassword ? <EyeOff size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
                </button>
              </span>
              {registering && <small id="password-hint">Mindestens 8 Zeichen</small>}
            </div>
            {error && <div className="auth-error" role="alert">{error}</div>}
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? 'Einen Moment …' : registering ? 'Konto anlegen' : 'Anmelden'}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
