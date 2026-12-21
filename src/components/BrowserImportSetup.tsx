import { useEffect, useMemo, useRef, useState } from 'react';
import { buildBookmarklet } from '../utils/browserImport';
import { CopyButton } from './AppleHealthSettings';

const isAppleTouch = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Settings section: set up the „🔖 → Essensplaner“ bookmarklet (utils/browserImport). */
export function BrowserImportSetup() {
  const bookmarklet = useMemo(() => buildBookmarklet(window.location.origin), []);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const [clickedHere, setClickedHere] = useState(false);
  const touch = useMemo(() => isAppleTouch(), []);

  // React blocks javascript: URLs in href — the draggable link gets it straight on the DOM.
  useEffect(() => {
    linkRef.current?.setAttribute('href', bookmarklet);
  }, [bookmarklet]);

  return (
    <div className="settings-section" id="browser-import">
      <h3>🔖 Rezepte aus dem Browser übernehmen</h3>
      <p className="health-hint">
        Für Rezepte hinter Login oder Abo (z. B. ChefSteps Studio Pass), die der URL-Import nicht lesen kann:
        Ein Lesezeichen nimmt das Rezept aus deinem eingeloggten Browser mit – Text, Foto und Adresse.
        Im Essensplaner öffnet sich dann „Neues Rezept“ mit dem vorausgefüllten 📝 Text-Import.
      </p>
      <div className="browser-import-row">
        <a
          ref={linkRef}
          className="btn btn-primary btn-sm browser-import-bookmarklet"
          draggable
          onClick={(e) => { e.preventDefault(); setClickedHere(true); }}
          title="In die Lesezeichenleiste ziehen"
        >🔖 → Essensplaner</a>
        <CopyButton text={bookmarklet} label="Code kopieren" className="btn btn-muted btn-sm" />
      </div>
      <p className="health-hint" style={{ marginTop: '6px' }}>
        {clickedHere
          ? 'Hier im Essensplaner macht das Lesezeichen nichts – zieh den Knopf in die Lesezeichenleiste oder kopiere den Code (Anleitung unten).'
          : touch
            ? 'Am iPhone/iPad: „Code kopieren“ und der Anleitung unten folgen.'
            : 'Am Computer: den Knopf mit der Maus in die Lesezeichenleiste ziehen.'}
      </p>

      <details className="health-setup" open={touch}>
        <summary>Anleitung: iPhone / iPad (Safari)</summary>
        <ol>
          <li>Oben auf <b>„Code kopieren“</b> tippen.</li>
          <li>
            Diese Seite als Lesezeichen sichern: Teilen-Symbol → <b>„Lesezeichen hinzufügen“</b>,
            Name <i>→ Essensplaner</i> → <b>Sichern</b>.
          </li>
          <li>
            Lesezeichen öffnen (Buch-Symbol) → <b>Bearbeiten</b> → das neue Lesezeichen antippen →
            die Adresse löschen und den kopierten Code einfügen → <b>Fertig</b>.
          </li>
          <li>
            Benutzen: Auf der Rezeptseite (eingeloggt, Rezept vollständig sichtbar) in die Adressleiste tippen,
            <i> Essensplaner</i> eintippen und das Lesezeichen in den Vorschlägen antippen – oder über das Buch-Symbol.
          </li>
        </ol>
      </details>
      <details className="health-setup" open={!touch}>
        <summary>Anleitung: Computer</summary>
        <ol>
          <li>Lesezeichenleiste einblenden: <b>Strg/⌘ + Umschalt + B</b> (Chrome, Edge, Firefox, Safari).</li>
          <li>Den Knopf <b>🔖 → Essensplaner</b> mit der Maus in die Leiste ziehen.</li>
          <li>Benutzen: Rezeptseite eingeloggt öffnen und auf das Lesezeichen klicken.</li>
        </ol>
      </details>
      <details className="health-setup">
        <summary>Code anzeigen</summary>
        <textarea
          className="textarea browser-import-code"
          readOnly
          value={bookmarklet}
          rows={4}
          onFocus={(e) => e.currentTarget.select()}
        />
      </details>

      <p className="health-hint" style={{ marginTop: '12px' }}>
        Tipp: Viel Drumherum auf der Seite? Markiere vorher Zutaten und Zubereitung – dann wird nur die Markierung übernommen.
        Die Daten reisen im #-Teil der Adresse, den kein Server zu sehen bekommt; erst „Rezept aus Text parsen“
        schickt den Text an die KI, genau wie beim Einfügen.
      </p>
    </div>
  );
}
