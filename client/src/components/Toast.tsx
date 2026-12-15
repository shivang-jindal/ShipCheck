/**
 * Toast notifications for transient confirmations.
 * Critical results stay visible in the page (Part A / A6).
 */

import type { ReactNode } from 'react';
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

import { CheckIcon, InfoIcon, WarningIcon } from './ui';

type ToastTone = 'success' | 'error' | 'info';

interface Toast {
  id: number;
  tone: ToastTone;
  message: ReactNode;
}

interface ToastApi {
  success: (message: ReactNode) => void;
  error: (message: ReactNode) => void;
  info: (message: ReactNode) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback(
    (tone: ToastTone, message: ReactNode) => {
      const id = nextId.current++;
      setToasts((current) => [...current, { id, tone, message }]);
      window.setTimeout(() => dismiss(id), 6000);
    },
    [dismiss],
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (message) => push('success', message),
      error: (message) => push('error', message),
      info: (message) => push('info', message),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 p-4 sm:items-end"
        aria-live="polite"
        aria-atomic="false"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role={toast.tone === 'error' ? 'alert' : 'status'}
            className={
              'pointer-events-auto flex w-full max-w-sm items-start gap-2 rounded-lg border border-line bg-surface-raised px-3 py-2 text-meta shadow-[var(--shadow-pop)] ' +
              (toast.tone === 'success'
                ? 'border-l-4 border-l-success'
                : toast.tone === 'error'
                  ? 'border-l-4 border-l-danger'
                  : 'border-l-4 border-l-info')
            }
          >
            <span className="mt-0.5">
              {toast.tone === 'success' ? (
                <CheckIcon className="h-4 w-4 text-success" />
              ) : toast.tone === 'error' ? (
                <WarningIcon className="h-4 w-4 text-danger" />
              ) : (
                <InfoIcon className="h-4 w-4 text-info" />
              )}
            </span>
            <span className="flex-1 text-ink">{toast.message}</span>
            <button
              type="button"
              className="rounded p-0.5 text-ink-subtle hover:text-ink"
              aria-label="Dismiss notification"
              onClick={() => dismiss(toast.id)}
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside <ToastProvider>');
  return context;
}
