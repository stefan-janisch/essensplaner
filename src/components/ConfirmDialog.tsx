import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { ModalPortal } from './Modal';

/** Small question before something that cannot be undone. The harmless answer has the focus. */
export function ConfirmDialog({ title, children, confirmLabel, onConfirm, onClose }: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <ModalPortal>
      <div className="modal-backdrop is-centered" onClick={onClose}>
        <div className="modal-content small-dialog" role="alertdialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
          <h2>{title}</h2>
          <p>{children}</p>
          <div className="small-dialog-actions">
            <button type="button" className="btn btn-outline" autoFocus onClick={onClose}>Abbrechen</button>
            <button type="button" className="btn btn-danger" onClick={onConfirm}>{confirmLabel}</button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
