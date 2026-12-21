import { Undo2 } from 'lucide-react';
import { dismissToast, useToasts } from '../utils/toasts';

/** Shows the messages of utils/toasts.ts above every view and dialog (mounted in App). */
export function ToastHost() {
  const toasts = useToasts();
  return (
    <div className="toast-host" role="status" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className="toast">
          <span className="toast-text">{t.text}{t.detail && <small>{t.detail}</small>}</span>
          {t.action && (
            <button type="button" onClick={() => { t.action!.onClick(); dismissToast(t.id); }}>
              <Undo2 size={16} aria-hidden /> {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
