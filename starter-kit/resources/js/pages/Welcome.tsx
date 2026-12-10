import { Head, usePage } from '@inertiajs/react';
import { useEffect, useState } from 'react';

interface Props {
    led_on: boolean;
    driver: string;
    host: string;
}

export default function Welcome({ led_on, driver, host }: Props) {
    const { name } = usePage<{ name: string }>().props;
    const [on, setOn] = useState(led_on);
    const [error, setError] = useState<string | null>(null);

    // A press of the button toggles the LED on the server: follow it.
    useEffect(() => {
        const timer = setInterval(async () => {
            const response = await fetch('/api/led', { headers: { Accept: 'application/json' } });
            if (response.ok) setOn(((await response.json()) as { on: boolean }).on);
        }, 1000);
        return () => clearInterval(timer);
    }, []);

    async function toggle() {
        setError(null);
        const response = await fetch('/api/led/toggle', {
            method: 'POST',
            headers: { Accept: 'application/json' },
        });
        if (response.ok) {
            setOn(((await response.json()) as { on: boolean }).on);
        } else {
            setError(`The LED did not switch (HTTP ${response.status}).`);
        }
    }

    return (
        <>
            <Head title={name} />
            <main className="min-h-screen bg-zinc-950 px-6 py-16 text-zinc-100">
                <div className="mx-auto max-w-xl">
                    <h1 className="text-3xl font-semibold tracking-tight text-white">{name}</h1>
                    <p className="mt-2 text-zinc-400">
                        {driver === 'mock'
                            ? `Simulated pins on ${host}. The same code drives real pins on a Pi.`
                            : `Real pins on ${host}.`}
                    </p>

                    <section className="mt-10 flex items-center gap-6 rounded-2xl border border-zinc-800 bg-zinc-900 p-6">
                        <span
                            aria-hidden
                            className={`h-14 w-14 shrink-0 rounded-full transition-colors ${
                                on ? 'bg-[#F53003] shadow-[0_0_32px_8px_rgba(245,48,3,0.45)]' : 'bg-zinc-700'
                            }`}
                        />
                        <div className="flex-1">
                            <h2 className="font-medium text-white">status_led, GPIO 17</h2>
                            <p className="text-sm text-zinc-400">
                                {on ? 'On' : 'Off'}. The button on GPIO 27 toggles it too.
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={toggle}
                            className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-zinc-950 hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F53003]"
                        >
                            {on ? 'Switch off' : 'Switch on'}
                        </button>
                    </section>
                    {error && <p className="mt-3 text-sm text-red-400">{error}</p>}

                    <h2 className="mt-12 font-medium text-white">Try it</h2>
                    <ul className="mt-3 space-y-3 text-sm text-zinc-300">
                        <li>
                            Open the{' '}
                            <a href="/pi" className="text-white underline underline-offset-4 hover:text-[#F53003]">
                                dashboard
                            </a>
                            : every pin, live.
                        </li>
                        <li>
                            Run <code className="rounded bg-zinc-800 px-1.5 py-0.5">laravel blink</code> in a terminal.
                        </li>
                        <li>
                            Press the button without touching it:{' '}
                            <code className="rounded bg-zinc-800 px-1.5 py-0.5">laravel gpio:press button</code>
                        </li>
                        <li>
                            Add your parts in <code className="rounded bg-zinc-800 px-1.5 py-0.5">src/hardware.rs</code>
                            . This page is{' '}
                            <code className="rounded bg-zinc-800 px-1.5 py-0.5">resources/js/pages/Welcome.tsx</code>.
                        </li>
                    </ul>
                </div>
            </main>
        </>
    );
}
