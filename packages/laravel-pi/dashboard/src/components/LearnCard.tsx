import { useEffect, useState } from 'react';
import { ApiError, api } from '../lib/api';
import { config } from '../lib/config';
import { Button, Card, ErrorBanner, StatusPill, useAction } from './ui';

/** `GET /api/pi/learn`, with the `learn` feature. */
export interface LearnStatus {
    relay: string;
    course_url: string;
    connected: boolean;
    watching: boolean;
    code: string | null;
    expires_at_ms: number | null;
    /** A lesson's wiring diagram, waiting for Use it. */
    offer?: { title: string; url: string; sent_at_ms: number } | null;
    /** The learner's progress, as the course sent it. */
    progress?: {
        lessons?: Record<string, { title: string; done: number[]; total: number }>;
        current?: { url: string; title: string };
    } | null;
    /** Whether lessons may press and switch parts: always with pretend pins. */
    control?: 'pretend' | 'allowed' | 'off';
}

function lessonsDone(progress: LearnStatus['progress']): number {
    return Object.values(progress?.lessons ?? {}).filter((l) => l.total > 0 && l.done.length >= l.total).length;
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

            {status.offer && (
                <div className="mt-4 rounded-xl border border-brand/40 bg-brand/10 p-3">
                    <p className="text-sm text-white">
                        The course sent the wiring for <b>{status.offer.title}</b>. Use it to see it on the Board page.
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                        <Button
                            variant="primary"
                            disabled={busy === 'offer'}
                            onClick={() =>
                                run('offer', async () => {
                                    setStatus(await api.post<LearnStatus>('/learn/offer'));
                                    location.assign(`${config.base}/board`);
                                })
                            }
                        >
                            {busy === 'offer' ? 'Using it' : 'Use it'}
                        </Button>
                        <Button
                            disabled={busy === 'offer'}
                            onClick={() => run('offer', async () => setStatus(await api.delete<LearnStatus>('/learn/offer')))}
                        >
                            Not now
                        </Button>
                    </div>
                </div>
            )}

            {status.progress?.current && (
                <p className="mt-4 text-sm text-zinc-300">
                    {lessonsDone(status.progress) > 0 && <>{lessonsDone(status.progress)} lessons done. </>}
                    Last open:{' '}
                    <a href={status.progress.current.url} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                        {status.progress.current.title}
                    </a>
                </p>
            )}

            {status.control === 'pretend' ? (
                <p className="mt-3 text-xs text-zinc-400">Lessons can press and switch your pretend parts.</p>
            ) : status.control ? (
                <label className="mt-3 flex items-start gap-2 text-sm text-zinc-300">
                    <input
                        type="checkbox"
                        className="mt-1"
                        checked={status.control === 'allowed'}
                        disabled={busy === 'control'}
                        onChange={(e) => {
                            const allowed = e.target.checked;
                            run('control', async () => setStatus(await api.post<LearnStatus>('/learn/control', { allowed })));
                        }}
                    />
                    <span>
                        Let lessons use my parts
                        <span className="block text-xs text-zinc-500">
                            A lesson page you connected can press buttons and switch LEDs, buzzers and relays on this Pi.
                        </span>
                    </span>
                </label>
            ) : null}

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
