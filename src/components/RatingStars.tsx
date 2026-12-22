import { Star } from 'lucide-react';

/** 1–5 stars. With `onRate` each star is a button; the current one again takes the rating back (0). */
export function RatingStars({ rating = 0, size = 20, onRate }: { rating?: number; size?: number; onRate?: (rating: number) => void }) {
  const star = (n: number) => <Star size={size} fill={n <= rating ? 'currentColor' : 'none'} aria-hidden />;
  if (!onRate) {
    return <span className="rating-stars" role="img" aria-label={`${rating} von 5 Sternen`}>{[1, 2, 3, 4, 5].map(n => <span key={n} className={n <= rating ? 'is-on' : undefined}>{star(n)}</span>)}</span>;
  }
  return (
    <span className="rating-stars" role="group" aria-label="Bewertung">
      {[1, 2, 3, 4, 5].map(n => (
        <button key={n} type="button" className={n <= rating ? 'is-on' : undefined} aria-pressed={n === rating}
          aria-label={n === rating ? `Bewertung mit ${n} zurücknehmen` : `Mit ${n} von 5 bewerten`} onClick={() => onRate(n === rating ? 0 : n)}>
          {star(n)}
        </button>
      ))}
      {!rating && <small>Noch nicht bewertet</small>}
    </span>
  );
}
