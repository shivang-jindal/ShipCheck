/** Shared layout for the signed-out screens. */

import type { ReactNode } from 'react';

import { Alert, Card } from '../components/ui';
import { ThemeToggle } from '../components/ThemeToggle';

export function AuthLayout({
  title,
  description,
  children,
  footer,
  width = 'sm',
}: {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'sm' | 'lg';
}) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-surface-sunken px-4 py-10">
      <div className={width === 'lg' ? 'w-full max-w-lg' : 'w-full max-w-sm'}>
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-md bg-brand-500 text-brand-contrast">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" aria-hidden="true"><path d="M4 7h10l4 4v6H4zM14 7v4h4M7 17h.01M15 17h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /><path d="M2 5h8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            </span>
            <span className="text-base font-bold tracking-tight text-ink">ShipCheck</span>
          </div>
          <ThemeToggle />
        </div>
        <Card bodyClassName="px-5 py-5">
          <h1 className="text-xl">{title}</h1>
          {description ? <p className="mt-1 text-meta text-ink-muted">{description}</p> : null}
          <div className="mt-4">{children}</div>
        </Card>
        {footer ? <div className="mt-4 text-center text-meta text-ink-muted">{footer}</div> : null}
        <p className="mt-6 text-center text-xs text-ink-subtle">
          ShipCheck is a shipment tracking tool. It records the tracking events it
          actually receives; it is not a carrier and does not guarantee delivery.
        </p>
      </div>
    </main>
  );
}

export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return <Alert tone="danger">{message}</Alert>;
}
