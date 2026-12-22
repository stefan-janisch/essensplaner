import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark } from 'lucide-react';
import { buildBookmarklet } from '../utils/browserImport';
import { CopyButton } from './AppleHealthSettings';

const isAppleTouch = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Settings, body of „Rezepte aus dem Browser“: set up the „🔖 → Essensplaner“ bookmarklet (utils/browserImport). */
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
    <>
      <p className="set-hint">
        Für Rezepte hinter Login oder Abo, die der Import über die Adresse nicht lesen kann (z. B. ChefSteps Studio Pass).
        Ein Lesezeichen nimmt Text, Foto und Adresse aus deinem Browser mit und öffnet hier „Neues Rezept“.
      </p>
      <div className="browser-import-row">
        <a
          ref={linkRef}
          className="btn btn-primary browser-import-bookmarklet"
          draggable
          onClick={(e) => { e.preventDefault(); setClickedHere(true); }}
          title="In die Lesezeichenleiste ziehen"
        ><Bookmark size={17} aria-hidden /> Essensplaner</a>
        <CopyButton text={bookmarklet} label="Code kopieren" className="btn btn-outline" />
      </div>
      <p className="set-hint">
        {clickedHere
          ? 'Hier im Essensplaner macht das Lesezeichen nichts – zieh den Knopf in die Lesezeichenleiste oder kopiere den Code (Anleitung unten).'
          : touch
            ? 'Am iPhone/iPad: „Code kopieren“ und der Anleitung unten folgen.'
            : 'Am Computer: den Knopf mit der Maus in die Lesezeichenleiste ziehen.'}
      </p>

      <details className="set-details" open={touch}>
        <summary>Anleitung: iPhone / iPad (Safari)</summary>
        <ol>
          <li>Oben auf <b>„Code kopieren“</b> tippen.</li>
          <li>
            Diese Seite als Lesezeichen sichern: Teilen-Symbol → <b>„Lesezeichen hinzufügen“</b>,
            Name <i>Essensplaner</i> → <b>Sichern</b>.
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
      <details className="set-details" open={!touch}>
        <summary>Anleitung: Computer</summary>
        <ol>
          <li>Lesezeichenleiste einblenden: <b>Strg/⌘ + Umschalt + B</b> (Chrome, Edge, Firefox, Safari).</li>
          <li>Den grünen Knopf <b>Essensplaner</b> mit der Maus in die Leiste ziehen.</li>
          <li>Benutzen: Rezeptseite eingeloggt öffnen und auf das Lesezeichen klicken.</li>
        </ol>
      </details>
      <details className="set-details">
        <summary>Code anzeigen</summary>
        <textarea
          className="textarea browser-import-code"
          readOnly
          value={bookmarklet}
          rows={4}
          onFocus={(e) => e.currentTarget.select()}
        />
      </details>

      <p className="set-hint">
        Tipp: Viel Drumherum auf der Seite? Markiere vorher Zutaten und Zubereitung – dann wird nur die Markierung übernommen.
        Die Daten reisen im #-Teil der Adresse, den kein Server zu sehen bekommt; erst „Rezept aus Text parsen“
        schickt den Text an die KI, genau wie beim Einfügen.
      </p>
    </>
  );
}
