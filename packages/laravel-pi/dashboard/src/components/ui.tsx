import { type ButtonHTMLAttributes, type ReactNode, useState } from 'react';
import { errorMessage } from '../lib/api';
import { type GpioEvent, formatTime } from '../lib/gpio';

/** Runs one action at a time and keeps its error. */
export function useAction() {
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function run(key: string, fn: () => Promise<unknown>) {
        setBusy(key);
        setError(null);
        try {
            await fn();
        } catch (err) {
            setError(errorMessage(err));
        } finally {
            setBusy(null);
        }
    }

    return { busy, error, run, clearError: () => setError(null) };
}

export function StatusPill({ active, label }: { active: boolean; label: string }) {
    return (
        <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                active
                    ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40'
                    : 'bg-zinc-800 text-zinc-400 ring-1 ring-zinc-700'
            }`}
        >
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
            {label}
        </span>
    );
}

export function MetricCard({
    label,
    value,
    sub,
    accent = 'text-white',
}: {
    label: string;
    value: string;
    sub: string;
    accent?: string;
}) {
    return (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
            <div className="text-xs font-medium text-zinc-400">{label}</div>
            <div className={`mt-1 text-xl font-bold tracking-tight tabular-nums sm:text-2xl ${accent}`}>{value}</div>
            <div className="mt-0.5 text-[11px] text-zinc-500">{sub}</div>
        </div>
    );
}

export function ErrorBanner({ message, onClose }: { message: string; onClose?: () => void }) {
    return (
        <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200"
        >
            <p>{message}</p>
            {onClose && (
                <button
                    type="button"
                    onClick={onClose}
                    className="shrink-0 rounded text-xs font-medium text-red-200 underline-offset-2 hover:underline"
                >
                    Dismiss
                </button>
            )}
        </div>
    );
}

const BUTTON_BASE =
    'rounded-lg px-3 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50';

export function Button({
    variant = 'secondary',
    className = '',
    ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'quiet' }) {
    const look =
        variant === 'primary'
            ? 'bg-brand text-white hover:bg-brand-dark'
            : variant === 'quiet'
              ? 'border border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700 text-xs py-1.5'
              : 'border border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700';
    return <button type="button" className={`${BUTTON_BASE} ${look} ${className}`} {...rest} />;
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
    return <div className={`rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 ${className}`}>{children}</div>;
}

function kindTone(kind: string): string {
    if (kind === 'interrupt') return 'bg-sky-500/20 text-sky-300';
    if (kind === 'pwm') return 'bg-indigo-500/20 text-indigo-300';
    if (kind === 'device') return 'bg-amber-500/20 text-amber-300';
    return 'bg-zinc-800 text-zinc-300';
}

/** The full event feed, for Home. */
export function EventFeed({ events, empty }: { events: GpioEvent[]; empty: string }) {
    if (events.length === 0) {
        return <div className="rounded-lg bg-zinc-950/70 p-4 font-mono text-xs text-zinc-500">{empty}</div>;
    }
    return (
        <ol className="max-h-72 space-y-1.5 overflow-y-auto font-mono text-xs" aria-label="Events, newest first">
            {events.map((ev) => (
                <li
                    key={ev.id}
                    className="flex items-center justify-between gap-3 rounded-lg bg-zinc-950/70 px-3 py-2"
                >
                    <div className="flex min-w-0 items-center gap-2.5">
                        <time className="shrink-0 tabular-nums text-zinc-500">{formatTime(ev.timestamp_ms)}</time>
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${kindTone(ev.kind)}`}>
                            {ev.kind}
                        </span>
                        {ev.name && (
                            <span className="shrink-0 rounded bg-brand/15 px-1.5 py-0.5 text-[10px] text-orange-200">
                                {ev.name}
                            </span>
                        )}
                        <span className="truncate text-zinc-200">{ev.message}</span>
                    </div>
                    {ev.level && (
                        <span className={`shrink-0 ${ev.level === 'high' ? 'text-emerald-400' : 'text-zinc-500'}`}>
                            {ev.level}
                        </span>
                    )}
                </li>
            ))}
        </ol>
    );
}

/** A short event list, for the side panels. */
export function RecentEvents({ events, empty, limit = 20 }: { events: GpioEvent[]; empty: string; limit?: number }) {
    return (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
            <h3 className="text-sm font-semibold text-zinc-200">Recent events</h3>
            <ol className="mt-2 max-h-72 space-y-1 overflow-y-auto text-xs">
                {events.length === 0 && <li className="text-zinc-500">{empty}</li>}
                {events.slice(0, limit).map((ev) => (
                    <li key={ev.id} className="flex gap-2 text-zinc-300">
                        <time className="shrink-0 tabular-nums text-zinc-500">{formatTime(ev.timestamp_ms)}</time>
                        {ev.name && <span className="shrink-0 font-mono text-orange-200">{ev.name}</span>}
                        <span className="truncate">{ev.message}</span>
                    </li>
                ))}
            </ol>
        </div>
    );
}
