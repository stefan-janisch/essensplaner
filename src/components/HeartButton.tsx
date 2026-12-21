import { Heart } from 'lucide-react';

/** Favourite on/off. A heart, because stars are the rating. `onPhoto`: round, over the recipe photo. */
export function HeartButton({ active, name, onToggle, onPhoto = false }: {
  active: boolean;
  name: string;
  onToggle: () => void;
  onPhoto?: boolean;
}) {
  return (
    <button
      type="button"
      className={`${onPhoto ? 'heart-photo' : 'icon-btn heart-btn'}${active ? ' is-active' : ''}`}
      aria-pressed={active}
      aria-label={active ? `„${name}“ aus den Favoriten nehmen` : `„${name}“ zu den Favoriten`}
      title={active ? 'Aus den Favoriten nehmen' : 'Zu den Favoriten'}
      onClick={e => { e.stopPropagation(); onToggle(); }}
    >
      <Heart size={20} fill={active ? 'currentColor' : 'none'} aria-hidden />
    </button>
  );
}
