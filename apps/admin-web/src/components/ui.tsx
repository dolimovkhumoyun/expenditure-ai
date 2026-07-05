/**
 * Shared UI primitives for the operator console. Small, composable, and consistent with the design
 * system in index.css (panels, mono numerics, chartreuse accent, status colors).
 */
import type { ReactNode } from 'react';

/** Page title block with a mono eyebrow. */
export function PageHeader({
  eyebrow,
  title,
  actions,
}: {
  eyebrow: ReactNode;
  title: string;
  actions?: ReactNode;
}): JSX.Element {
  return (
    <div className="mb-6 flex items-end justify-between gap-4 animate-rise">
      <div>
        <div className="label-eyebrow mb-1">{eyebrow}</div>
        <h1 className="font-display text-3xl font-800 tracking-tight text-ink">{title}</h1>
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

const STATUS_TONE: Record<string, string> = {
  ACTIVE: 'text-ok border-[#234a33] bg-[#0f2018]',
  CONFIRMED: 'text-ok border-[#234a33] bg-[#0f2018]',
  REPLIED: 'text-ok border-[#234a33] bg-[#0f2018]',
  SUSPENDED: 'text-danger border-[#4a2b2b] bg-[#221313]',
  DELETED: 'text-danger border-[#4a2b2b] bg-[#221313]',
  LEFT: 'text-faint border-line bg-surface-2',
  PENDING: 'text-warn border-[#4a3c22] bg-[#211a10]',
  OPEN: 'text-warn border-[#4a3c22] bg-[#211a10]',
  PRO: 'text-accent border-[#3f4a1a] bg-[#191d0d]',
  FREE: 'text-dim border-line bg-surface-2',
  SUPERADMIN: 'text-accent border-[#3f4a1a] bg-[#191d0d]',
  SUPPORT: 'text-dim border-line bg-surface-2',
};

export function Badge({ children }: { children: string }): JSX.Element {
  const tone = STATUS_TONE[children] ?? 'text-dim border-line bg-surface-2';
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-2xs uppercase tracking-[0.1em] ${tone}`}
    >
      {children}
    </span>
  );
}

/** Right-aligned tabular mono value (money, counts, ids). */
export function Num({ children, className = '' }: { children: ReactNode; className?: string }): JSX.Element {
  return <span className={`tabular ${className}`}>{children}</span>;
}

export function Spinner(): JSX.Element {
  return (
    <div className="flex items-center gap-2 py-10 font-mono text-2xs uppercase tracking-[0.2em] text-faint">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
      loading
    </div>
  );
}

export function EmptyState({ label }: { label: string }): JSX.Element {
  return (
    <div className="grid place-items-center py-16 text-center font-mono text-xs uppercase tracking-[0.15em] text-faint">
      {label}
    </div>
  );
}

export function ErrorNote({ message }: { message: string }): JSX.Element {
  return (
    <div className="rounded-md border border-[#4a2b2b] bg-[#1a1010] px-4 py-3 font-mono text-xs text-danger">
      {message}
    </div>
  );
}

/** Small labelled stat used in detail panels. */
export function Stat({ label, value }: { label: string; value: ReactNode }): JSX.Element {
  return (
    <div>
      <div className="label-eyebrow mb-1">{label}</div>
      <div className="font-mono text-sm text-ink">{value}</div>
    </div>
  );
}

/** Fractional usage bar (used vs limit; null limit ⇒ unlimited). */
export function Meter({ used, limit }: { used: number; limit: number | null }): JSX.Element {
  const pct = limit == null ? 0 : Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  const over = limit != null && used > limit;
  return (
    <div>
      <div className="mb-1 flex justify-between font-mono text-2xs text-dim">
        <span className="tabular">{used}</span>
        <span className="tabular text-faint">{limit == null ? '∞' : limit}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
        <div
          className={`h-full rounded-full ${over ? 'bg-danger' : 'bg-accent'}`}
          style={{ width: limit == null ? '8%' : `${pct}%` }}
        />
      </div>
    </div>
  );
}
