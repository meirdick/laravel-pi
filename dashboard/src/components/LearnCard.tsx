import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { Button, Card, ErrorBanner, StatusPill, useAction } from './ui';

/** `GET /api/pi/learn`, with the `learn` feature. */
export interface LearnStatus {
    relay: string;
    course_url: string;
    connected: boolean;
    watching: boolean;
    code: string | null;
    expires_at_ms: number | null;
}

const REFRESH_MS = 4000;

function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}

/** The pairing code for the course site. Shows nothing when the app has no `learn` feature. */
export default function LearnCard() {
    const [status, setStatus] = useState<LearnStatus | null>(null);
    const [confirming, setConfirming] = useState(false);
    const { busy, error, run, clearError } = useAction();

    useEffect(() => {
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const load = async () => {
            try {
                const next = await api.get<LearnStatus>('/learn');
                if (!stopped) setStatus(next);
            } catch (err) {
                // 404: the app was built without the `learn` feature, or PI_LEARN=false.
                if (err instanceof ApiError && err.status === 404) {
                    if (!stopped) setStatus(null);
                    return;
                }
            }
            if (!stopped) timer = setTimeout(load, REFRESH_MS);
        };
        void load();
        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, []);

    if (!status) return null;

    const host = hostOf(status.course_url);
    const line = !status.connected
        ? 'Not connected to the course site. Is the Pi online?'
        : status.watching
          ? 'A lesson is watching this Pi. No need to type the code again.'
          : 'Connected. No lesson is open yet.';

    return (
        <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-white">Learn</h2>
                <StatusPill
                    active={status.connected && status.watching}
                    label={!status.connected ? 'Not connected' : status.watching ? 'Watching' : 'Connected'}
                />
            </div>

            {error && (
                <div className="mt-3">
                    <ErrorBanner message={error} onClose={clearError} />
                </div>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
                <div
                    aria-label="Pairing code"
                    className="font-mono text-4xl font-bold tracking-widest text-white tabular-nums sm:text-5xl"
                >
                    {status.code ?? '———'}
                </div>
                <p className="text-sm text-zinc-300">
                    Open{' '}
                    <a
                        href={status.course_url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-brand hover:underline"
                    >
                        {host}
                    </a>{' '}
                    and type this code.
                </p>
            </div>

            <p className="mt-3 text-xs text-zinc-400">{line}</p>
            <p className="mt-1 text-xs text-zinc-500">
                The code changes every 15 minutes and when the Pi restarts. A lesson you already connected stays
                connected. Type the newest code only on a new browser.
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-2">
                {confirming ? (
                    <>
                        <span className="text-xs text-zinc-300">
                            Stop every browser that typed the code? You get a new code.
                        </span>
                        <Button
                            variant="primary"
                            disabled={busy === 'unpair'}
                            onClick={() =>
                                run('unpair', async () => {
                                    setStatus(await api.post<LearnStatus>('/learn/unpair'));
                                    setConfirming(false);
                                })
                            }
                        >
                            {busy === 'unpair' ? 'Ending' : 'Yes, end it'}
                        </Button>
                        <Button disabled={busy === 'unpair'} onClick={() => setConfirming(false)}>
                            Keep it
                        </Button>
                    </>
                ) : (
                    <Button variant="quiet" onClick={() => setConfirming(true)}>
                        End pairing
                    </Button>
                )}
            </div>
        </Card>
    );
}
