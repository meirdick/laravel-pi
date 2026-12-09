import { type FormEvent, useEffect, useState } from 'react';
import { useTitle } from '../components/Layout';
import { ApiError, api } from '../lib/api';
import { config, nextPath } from '../lib/config';

/**
 * The access code form. On `/pi/pair` it goes to `?next=` after pairing.
 * On any other page it reloads that page.
 */
export default function Pair({ atPairRoute }: { atPairRoute: boolean }) {
    const [code, setCode] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    useTitle('Enter access code');

    const target = atPairRoute ? nextPath() : window.location.pathname + window.location.search;

    async function submit(e: FormEvent) {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
            await api.post('/pair', { code: code.trim() });
            window.location.assign(target);
            return;
        } catch (err) {
            if (!(err instanceof ApiError)) setError(String(err));
            else if (err.status === 0) setError(err.message);
            else if (err.bodyMessage) setError(err.bodyMessage);
            else if (err.status === 429) setError('Too many tries. Wait one minute, then try again.');
            else setError('That access code is wrong. Check the code that the deploy script printed.');
        }
        setBusy(false);
    }

    return (
        <main className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 text-zinc-100 antialiased">
            <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6">
                <div
                    aria-hidden
                    className="mb-4 flex h-9 w-9 items-center justify-center rounded-lg bg-brand/15 text-sm font-bold text-brand ring-1 ring-brand/30"
                >
                    Pi
                </div>
                <h1 className="text-lg font-semibold text-white">Enter access code</h1>
                <p className="mt-1 text-sm text-zinc-400">
                    {config.name} drives real hardware, so it needs its access code. You enter it once per browser.
                </p>
                <label htmlFor="code" className="mt-5 block text-xs font-medium text-zinc-300">
                    Access code
                </label>
                <input
                    id="code"
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    aria-invalid={error !== null}
                    aria-describedby={error ? 'code-error' : undefined}
                    className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-lg tracking-widest text-white"
                />
                {error && (
                    <p id="code-error" role="alert" className="mt-2 text-xs text-red-300">
                        {error}
                    </p>
                )}
                <button
                    type="submit"
                    disabled={busy || code.trim() === ''}
                    className="mt-5 w-full rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white transition hover:bg-brand-dark disabled:opacity-50"
                >
                    {busy ? 'Checking' : 'Unlock'}
                </button>
            </form>
        </main>
    );
}

/** `/pi/pair` when no code is needed: go straight on. */
export function PairNotNeeded() {
    useEffect(() => {
        window.location.replace(nextPath());
    }, []);
    return (
        <main className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 text-sm text-zinc-400">
            <p role="status">This browser is already unlocked. Opening the dashboard.</p>
        </main>
    );
}
