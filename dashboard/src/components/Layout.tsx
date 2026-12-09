import { type ReactNode, useEffect } from 'react';
import { config } from '../lib/config';
import type { Telemetry } from '../lib/gpio';
import { Link } from '../lib/router';

const TABS = [
    { id: 'home', to: '', label: 'Home' },
    { id: 'board', to: '/board', label: 'Board' },
    { id: 'wiring', to: '/wiring', label: 'Wiring' },
    { id: 'workbench', to: '/workbench', label: 'Workbench' },
] as const;

export type TabId = (typeof TABS)[number]['id'];

export function useTitle(title: string) {
    useEffect(() => {
        document.title = title ? `${title} | ${config.name}` : config.name;
    }, [title]);
}

export function PageTabs({ current }: { current: TabId }) {
    return (
        <nav aria-label="Views" className="flex rounded-lg bg-zinc-900 p-1 ring-1 ring-zinc-800">
            {TABS.map((tab) => (
                <Link
                    key={tab.id}
                    to={tab.to}
                    aria-current={tab.id === current ? 'page' : undefined}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                        tab.id === current ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-white'
                    }`}
                >
                    {tab.label}
                </Link>
            ))}
        </nav>
    );
}

/** Says where the server runs and whether its pins are real or simulated. */
export function DriverBadge({ telemetry }: { telemetry: Telemetry }) {
    const host = config.host;
    const real = telemetry.is_hardware;
    const label =
        telemetry.driver === 'mock'
            ? `${host} · simulated pins`
            : real
              ? `${host} · ${telemetry.board_model} · real pins`
              : `${host} · driver: ${telemetry.driver}`;
    const tone =
        telemetry.driver === 'mock'
            ? 'bg-amber-500/10 text-amber-300 ring-amber-500/30'
            : real
              ? 'bg-emerald-500/10 text-emerald-300 ring-emerald-500/30'
              : 'bg-zinc-800 text-zinc-300 ring-zinc-700';
    const dot = telemetry.driver === 'mock' ? 'bg-amber-400' : real ? 'bg-emerald-400' : 'bg-zinc-500';
    return (
        <span
            title={label}
            className={`inline-flex max-w-[60vw] items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 sm:max-w-none ${tone}`}
        >
            <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
            <span className="truncate">{label}</span>
        </span>
    );
}

function LiveBadge({ connected }: { connected: boolean }) {
    return (
        <span
            role="status"
            className={`hidden items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 sm:inline-flex ${
                connected ? 'bg-sky-500/10 text-sky-300 ring-sky-500/30' : 'bg-zinc-800 text-zinc-400 ring-zinc-700'
            }`}
        >
            <span
                aria-hidden
                className={`h-1.5 w-1.5 rounded-full ${connected ? 'animate-pulse bg-sky-400' : 'bg-zinc-500'}`}
            />
            {connected ? 'Live' : 'Connecting'}
        </span>
    );
}

export function Layout({
    current,
    title,
    telemetry,
    connected,
    wide,
    children,
}: {
    current: TabId;
    title: string;
    telemetry: Telemetry;
    connected: boolean;
    wide?: boolean;
    children: ReactNode;
}) {
    useTitle(current === 'home' ? '' : title);
    const width = wide ? 'max-w-7xl' : 'max-w-6xl';

    return (
        <div className="min-h-screen bg-zinc-950 text-zinc-100 antialiased selection:bg-orange-500/30">
            <header className="sticky top-0 z-20 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur">
                <div className={`mx-auto flex ${width} flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6`}>
                    <div className="flex min-w-0 items-center gap-3">
                        <div
                            aria-hidden
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand/15 text-sm font-bold text-brand ring-1 ring-brand/30"
                        >
                            Pi
                        </div>
                        <div className="min-w-0">
                            <div className="flex items-center gap-2">
                                <h1 className="truncate text-sm font-semibold tracking-tight text-white sm:text-base">
                                    {config.name}
                                    {current !== 'home' && <span className="text-zinc-400">: {title}</span>}
                                </h1>
                                {config.laravelVersion && (
                                    <span className="rounded-full bg-zinc-800 px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                                        v{config.laravelVersion}
                                    </span>
                                )}
                            </div>
                            <p className="truncate text-xs text-zinc-400">
                                {telemetry.board_model} · {telemetry.arch}
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                        <DriverBadge telemetry={telemetry} />
                        <LiveBadge connected={connected} />
                        <PageTabs current={current} />
                    </div>
                </div>
            </header>
            <main className={`mx-auto ${width} px-4 py-6 sm:px-6`}>{children}</main>
        </div>
    );
}
