import type { ReactNode } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  disabled?: boolean;
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = true,
  disabled = false,
  children,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="w-full max-w-md rounded-xl border border-[#2B3140] bg-[#171A21] p-6 shadow-2xl">
        <h3 id="confirm-dialog-title" className="text-base font-semibold text-[#EEF0F6]">
          {title}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-[#9BA3B4]">{description}</p>
        {children && <div className="mt-4 space-y-3">{children}</div>}
        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={disabled}
            onClick={onCancel}
            className="h-10 rounded-lg border border-[#2B3140] bg-[#1D212B] px-4 text-sm font-medium text-[#D1D6E3] transition-colors hover:bg-[#252A37] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onConfirm}
            className={`h-10 rounded-lg px-4 text-sm font-medium text-white transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
              danger
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-[#6366F1] hover:bg-[#5457E5]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

