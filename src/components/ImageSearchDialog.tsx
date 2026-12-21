import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { ModalPortal } from './Modal';
import { IMAGE_SEARCH_MAX_QUERY } from '../utils/imageSearch';
import type { ImageSearchResult } from '../utils/imageSearch';

/** Thumbnails per „Mehr Bilder“ step (the search returns up to 100). */
const PAGE = 24;

interface ImageSearchDialogProps {
  /** Search term the dialog starts with (see imageSearchQuery). */
  initialQuery: string;
  /** The picked image as JPEG (≤ 1600 px); `lowRes` = only the search engine's thumbnail was available. */
  onPick: (file: File, info: { lowRes: boolean }) => void;
  onClose: () => void;
}

/**
 * 🔍 Bildersuche: searches the web for the dish (DuckDuckGo images via the server, no API key) and
 * lets the user pick a photo. Nothing is saved here — the form uploads the picked file with the recipe.
 */
export function ImageSearchDialog({ initialQuery, onPick, onClose }: ImageSearchDialogProps) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<ImageSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState(PAGE);
  /** Thumbnails that did not load — hidden from the grid. */
  const [broken, setBroken] = useState<Set<string>>(() => new Set());
  /** Image being downloaded after a tap, and images whose download failed (with the reason). */
  const [picking, setPicking] = useState<string | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const searchRun = useRef(0);

  const search = useCallback(async (term: string) => {
    const q = term.trim();
    if (q.length < 2) { setError('Bitte einen Suchbegriff eingeben.'); return; }
    const run = ++searchRun.current;
    setSearching(true);
    setError(null);
    try {
      const data = await api.get<{ results: ImageSearchResult[] }>(`/api/image-search?q=${encodeURIComponent(q)}`);
      if (run !== searchRun.current) return;
      setResults(data.results);
      setVisible(PAGE);
      setBroken(new Set());
      setFailed({});
      if (data.results.length === 0) setError('Keine Bilder gefunden – probier einen anderen Suchbegriff.');
    } catch (err) {
      if (run === searchRun.current) setError(err instanceof Error ? err.message : 'Die Bildersuche ist fehlgeschlagen.');
    } finally {
      if (run === searchRun.current) setSearching(false);
    }
  }, []);

  // Search right away with the recipe name.
  const startQuery = useRef(initialQuery);
  useEffect(() => {
    const timer = setTimeout(() => { void search(startQuery.current); }, 0);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pick = async (result: ImageSearchResult) => {
    if (picking) return;
    setPicking(result.image);
    try {
      const { blob, headers } = await api.postBlob('/api/image-search/fetch', {
        image: result.image, thumbnail: result.thumbnail, pageUrl: result.pageUrl,
      });
      const file = new File([blob], 'bildersuche.jpg', { type: 'image/jpeg' });
      onPick(file, { lowRes: headers.get('X-Image-Source') === 'thumbnail' });
    } catch (err) {
      setFailed(prev => ({ ...prev, [result.image]: err instanceof Error ? err.message : 'Bild nicht verfügbar' }));
      setPicking(null);
    }
  };

  const usable = (results ?? []).filter(r => !broken.has(r.thumbnail));
  const shown = usable.slice(0, visible);

  return (
    <ModalPortal>
      <div className="modal-backdrop" onClick={onClose}>
        <div
          className="modal-content image-search-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="image-search-title"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="image-search-head">
            <h3 id="image-search-title">Bild suchen</h3>
            <button type="button" className="btn-ghost image-search-close" onClick={onClose} aria-label="Schließen">×</button>
          </div>

          <div className="image-search-bar">
            <input
              className="input"
              type="search"
              value={query}
              maxLength={IMAGE_SEARCH_MAX_QUERY}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void search(query); } }}
              placeholder="Gericht, z. B. Pad See Ew"
              aria-label="Suchbegriff"
            />
            <button type="button" className="btn btn-primary" onClick={() => void search(query)} disabled={searching}>
              {searching ? 'Suche…' : 'Suchen'}
            </button>
          </div>

          <div className="image-search-results" aria-busy={searching}>
            {error && <p className="image-search-message">{error}</p>}
            {!error && results === null && (
              <div className="image-search-grid" aria-hidden="true">
                {Array.from({ length: 12 }, (_, i) => <div key={i} className="image-search-placeholder" />)}
              </div>
            )}
            {shown.length > 0 && (
              <>
                <p className="image-search-hint">Tippe auf ein Bild, um es zu übernehmen.</p>
                <div className={`image-search-grid${searching ? ' is-stale' : ''}`}>
                  {shown.map(r => (
                    <figure key={r.image} className="image-search-tile">
                      <button
                        type="button"
                        className="image-search-pick"
                        onClick={() => void pick(r)}
                        disabled={picking !== null}
                        title={r.title || 'Dieses Bild übernehmen'}
                      >
                        <img
                          src={r.thumbnail}
                          alt={r.title || 'Suchergebnis'}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={() => setBroken(prev => new Set(prev).add(r.thumbnail))}
                        />
                        {picking === r.image && <span className="image-search-status">Wird geladen…</span>}
                        {failed[r.image] && <span className="image-search-status is-error">{failed[r.image]}</span>}
                      </button>
                      <figcaption>
                        {r.pageUrl
                          ? <a href={r.pageUrl} target="_blank" rel="noopener noreferrer" title="Seite öffnen">{r.site}</a>
                          : <span>{r.site}</span>}
                        {r.width && r.height ? <span className="image-search-size">{r.width}×{r.height}</span> : null}
                      </figcaption>
                    </figure>
                  ))}
                </div>
                {usable.length > visible && (
                  <button type="button" className="btn btn-muted image-search-more" onClick={() => setVisible(v => v + PAGE)}>
                    Mehr Bilder
                  </button>
                )}
              </>
            )}
            <p className="image-search-credit">Über die DuckDuckGo-Bildersuche · Bildrechte bei den jeweiligen Seiten</p>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
