import { Head, usePage } from '@inertiajs/react';
import { useEffect, useState } from 'react';

interface State {
    porch_light: boolean;
    chime: boolean;
}

interface Props {
    state: State;
    driver: string;
    host: string;
}

async function post(path: string): Promise<Response> {
    return fetch(path, { method: 'POST', headers: { Accept: 'application/json' } });
}

export default function Doorbell({ state: initial, driver, host }: Props) {
    const { name } = usePage<{ name: string }>().props;
    const [state, setState] = useState(initial);
    const [error, setError] = useState<string | null>(null);

    // The doorbell, a command, or the dashboard can change the parts: follow them.
    useEffect(() => {
        const timer = setInterval(async () => {
            const response = await fetch('/api/doorbell', { headers: { Accept: 'application/json' } });
            if (response.ok) setState((await response.json()) as State);
        }, 500);
        return () => clearInterval(timer);
    }, []);

    async function run(path: string, what: string) {
        setError(null);
        const response = await post(path);
        if (!response.ok) setError(`${what} did not work (HTTP ${response.status}).`);
    }

    return (
        <>
            <Head title={name} />
            <main className="min-h-screen bg-zinc-950 px-6 py-16 text-zinc-100">
                <div className="mx-auto max-w-xl">
                    <h1 className="text-3xl font-semibold tracking-tight text-white">{name}</h1>
                    <p className="mt-2 text-zinc-400">
                        A ring lights the porch for two minutes and plays the chime.
                        {driver === 'mock'
                            ? ` Simulated pins on ${host}. The same code drives real pins on a Pi.`
                            : ` Real pins on ${host}.`}
                    </p>

                    <section className="mt-10 rounded-2xl border border-zinc-800 bg-zinc-900 p-6">
                        <div className="flex items-center gap-6">
                            <span
                                aria-hidden
                                className={`h-14 w-14 shrink-0 rounded-full transition-colors ${
                                    state.porch_light
                                        ? 'bg-amber-300 shadow-[0_0_36px_10px_rgba(252,211,77,0.45)]'
                                        : 'bg-zinc-700'
                                }`}
                            />
                            <div className="flex-1">
                                <h2 className="font-medium text-white">Porch light</h2>
                                <p className="text-sm text-zinc-400">
                                    {state.porch_light ? 'On' : 'Off'}
                                    {state.chime ? '. The chime is playing.' : '.'}
                                </p>
                            </div>
                        </div>
                        <div className="mt-6 flex flex-wrap gap-3">
                            <button
                                type="button"
                                onClick={() => run('/api/doorbell/ring', 'The ring')}
                                className="rounded-lg bg-[#F53003] px-4 py-2 text-sm font-medium text-white hover:bg-[#d92a02] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                            >
                                Ring the doorbell
                            </button>
                            <button
                                type="button"
                                onClick={() => run('/api/porch-light/toggle', 'The porch light')}
                                className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-zinc-950 hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F53003]"
                            >
                                {state.porch_light ? 'Switch the porch light off' : 'Switch the porch light on'}
                            </button>
                        </div>
                        {error && <p className="mt-3 text-sm text-red-400">{error}</p>}
                    </section>

                    <h2 className="mt-12 font-medium text-white">Try it</h2>
                    <ul className="mt-3 space-y-3 text-sm text-zinc-300">
                        <li>
                            Open the{' '}
                            <a
                                href="/pi/board"
                                className="text-white underline underline-offset-4 hover:text-[#F53003]"
                            >
                                board
                            </a>{' '}
                            to see the parts and their wires.
                        </li>
                        <li>
                            Ring from a terminal:{' '}
                            <code className="rounded bg-zinc-800 px-1.5 py-0.5">laravel ring</code>
                        </li>
                        <li>
                            The ring is <code className="rounded bg-zinc-800 px-1.5 py-0.5">src/listeners/mod.rs</code>.
                            The wiring is <code className="rounded bg-zinc-800 px-1.5 py-0.5">src/hardware.rs</code>.
                        </li>
                    </ul>
                </div>
            </main>
        </>
    );
}
