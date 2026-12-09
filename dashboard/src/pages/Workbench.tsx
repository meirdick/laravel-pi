import { useState } from 'react';
import { Layout } from '../components/Layout';
import { ErrorBanner, useAction } from '../components/ui';
import { api } from '../lib/api';
import { type HeaderPin, type PiState, type PinSnapshot, formatTime } from '../lib/gpio';

interface Props {
    state: PiState;
    connected: boolean;
}

const MODES = [
    ['output', 'Output'],
    ['input', 'Input, floating'],
    ['pull_up', 'Input, pull-up'],
    ['pull_down', 'Input, pull-down'],
] as const;

function pinDotColor(info: HeaderPin, snap?: PinSnapshot): string {
    if (info.kind === 'power_5v') return 'bg-red-500 ring-red-400/50';
    if (info.kind === 'power_3v3') return 'bg-amber-400 ring-amber-300/50';
    if (info.kind === 'ground') return 'bg-zinc-600 ring-zinc-500/40';
    if (info.kind === 'reserved') return 'bg-purple-500/60 ring-purple-400/40';
    if (snap?.mode === 'pwm' || snap?.pwm) return 'bg-indigo-400 ring-indigo-300/70';
    if (snap?.level === 'high') return 'bg-emerald-400 ring-emerald-300/80 shadow-[0_0_10px_rgba(52,211,153,0.7)]';
    return 'bg-zinc-800 ring-zinc-600';
}

export default function Workbench({ state, connected }: Props) {
    const { pins, header, telemetry, events, wiring } = state;
    const [selectedBcm, setSelectedBcm] = useState<number>(17);
    const [pwmFreq, setPwmFreq] = useState<number>(440);
    const [pwmDuty, setPwmDuty] = useState<number>(50);
    const [labelInput, setLabelInput] = useState<string>('');
    const { error, run, clearError } = useAction();

    const pinMap = new Map(pins.map((p) => [p.bcm, p]));
    const selected = pinMap.get(selectedBcm) ?? pins[0];
    const partOn = (bcm: number) => wiring.find((p) => p.pin === bcm);

    // Pair physical pins into 20 rows: [odd (left), even (right)].
    const sorted = [...header].sort((a, b) => a.physical - b.physical);
    const rows: [HeaderPin, HeaderPin | undefined][] = [];
    for (let i = 0; i < sorted.length; i += 2) rows.push([sorted[i], sorted[i + 1]]);

    const act = (fn: () => Promise<unknown>) => run('busy', fn);

    // A plain function, not a component, so buttons keep focus across live updates.
    function pinButton(info: HeaderPin, side: 'left' | 'right') {
        const snap = info.bcm !== null ? pinMap.get(info.bcm) : undefined;
        const isSelected = info.bcm !== null && info.bcm === selected?.bcm;
        const usable = info.kind === 'gpio' && snap !== undefined;
        const part = info.bcm !== null ? partOn(info.bcm) : undefined;
        const caption = part ? part.label || part.name : snap ? snap.label : info.alt;
        const dot = <span aria-hidden className={`h-3 w-3 shrink-0 rounded-full ring-2 ${pinDotColor(info, snap)}`} />;
        const number = <span className="w-5 text-center text-[10px] text-zinc-500">{info.physical}</span>;
        const name = <span className="font-semibold text-zinc-200">{info.name}</span>;
        const cap = <span className="truncate text-[11px] text-zinc-400">{caption}</span>;
        return (
            <button
                type="button"
                disabled={!usable}
                aria-pressed={usable ? isSelected : undefined}
                aria-label={`Pin ${info.physical}, ${info.name}${snap ? `, ${snap.level}` : ''}${part ? `, ${caption}` : ''}`}
                onClick={() => info.bcm !== null && setSelectedBcm(info.bcm)}
                className={`flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
                    side === 'left' ? 'justify-end text-right' : 'justify-start text-left'
                } ${
                    isSelected
                        ? 'bg-brand/15 ring-1 ring-brand/60'
                        : usable
                          ? 'bg-zinc-950/60 hover:bg-zinc-800/80'
                          : 'cursor-default bg-zinc-950/30 opacity-75'
                }`}
            >
                {side === 'left' ? (
                    <>
                        {cap}
                        {name}
                        {number}
                        {dot}
                    </>
                ) : (
                    <>
                        {dot}
                        {number}
                        {name}
                        {cap}
                    </>
                )}
            </button>
        );
    }

    return (
        <Layout current="workbench" title="Workbench" telemetry={telemetry} connected={connected}>
            <div className="grid gap-6 lg:grid-cols-12">
                <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 lg:col-span-7">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h2 className="text-base font-semibold text-white">40-pin header</h2>
                            <p className="text-xs text-zinc-400">Click a GPIO pin to inspect it or drive it.</p>
                        </div>
                        <button
                            type="button"
                            onClick={() => act(() => api.post('/all-off'))}
                            className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-700"
                        >
                            All outputs off
                        </button>
                    </div>

                    <div className="mt-4 space-y-1">
                        {rows.map(([left, right]) => (
                            <div key={left.physical} className="grid grid-cols-2 gap-1.5 font-mono text-xs">
                                {pinButton(left, 'left')}
                                {right ? pinButton(right, 'right') : <span />}
                            </div>
                        ))}
                    </div>
                </section>

                <section className="space-y-4 lg:col-span-5">
                    {error && <ErrorBanner message={error} onClose={clearError} />}

                    {selected && (
                        <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5" aria-live="polite">
                            <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                    <div className="font-mono text-xs text-zinc-400">
                                        GPIO {selected.bcm}, pin {selected.physical_pin}
                                    </div>
                                    <h2 className="mt-1 truncate text-xl font-bold text-white">{selected.label}</h2>
                                    <p className="text-xs text-zinc-400">{selected.alt_function}</p>
                                </div>
                                <span
                                    className={`shrink-0 rounded-full px-3 py-1 font-mono text-xs font-semibold ${
                                        selected.level === 'high'
                                            ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                                            : 'bg-zinc-800 text-zinc-400 ring-1 ring-zinc-700'
                                    }`}
                                >
                                    {selected.mode} · {selected.level}
                                </span>
                            </div>

                            <div className="grid grid-cols-3 gap-2">
                                <button
                                    type="button"
                                    onClick={() => act(() => api.post(`/pins/${selected.bcm}/write`, { level: 'high' }))}
                                    className="rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
                                >
                                    Set high (3.3 V)
                                </button>
                                <button
                                    type="button"
                                    onClick={() => act(() => api.post(`/pins/${selected.bcm}/write`, { level: 'low' }))}
                                    className="rounded-xl bg-zinc-800 px-3 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-700"
                                >
                                    Set low (0 V)
                                </button>
                                <button
                                    type="button"
                                    onClick={() => act(() => api.post(`/pins/${selected.bcm}/toggle`))}
                                    className="rounded-xl bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-dark"
                                >
                                    Toggle
                                </button>
                            </div>

                            <fieldset>
                                <legend className="mb-1.5 text-xs font-medium text-zinc-400">Direction and pull</legend>
                                <div className="grid grid-cols-2 gap-2">
                                    {MODES.map(([mode, title]) => (
                                        <button
                                            key={mode}
                                            type="button"
                                            onClick={() =>
                                                act(() =>
                                                    api.post(`/pins/${selected.bcm}/mode`, {
                                                        mode,
                                                        label: labelInput || undefined,
                                                    }),
                                                )
                                            }
                                            className="rounded-lg border border-zinc-700 bg-zinc-950/70 px-3 py-1.5 text-xs text-zinc-200 hover:border-zinc-500"
                                        >
                                            {title}
                                        </button>
                                    ))}
                                </div>
                            </fieldset>

                            <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3">
                                <div className="flex items-center justify-between text-xs">
                                    <span className="font-medium text-zinc-300">Software PWM</span>
                                    <span className="font-mono text-indigo-300">
                                        {pwmFreq} Hz · {pwmDuty}%
                                    </span>
                                </div>
                                <div className="space-y-1.5">
                                    <label className="block text-[11px] text-zinc-500">
                                        Frequency
                                        <input
                                            type="range"
                                            min={50}
                                            max={2000}
                                            step={10}
                                            value={pwmFreq}
                                            onChange={(e) => setPwmFreq(Number(e.target.value))}
                                            className="mt-1 block w-full accent-indigo-500"
                                        />
                                    </label>
                                    <label className="block text-[11px] text-zinc-500">
                                        Duty cycle
                                        <input
                                            type="range"
                                            min={5}
                                            max={95}
                                            step={5}
                                            value={pwmDuty}
                                            onChange={(e) => setPwmDuty(Number(e.target.value))}
                                            className="mt-1 block w-full accent-indigo-500"
                                        />
                                    </label>
                                </div>
                                <div className="flex gap-2">
                                    <button
                                        type="button"
                                        onClick={() =>
                                            act(() =>
                                                api.post(`/pins/${selected.bcm}/pwm`, {
                                                    frequency_hz: pwmFreq,
                                                    duty_cycle: pwmDuty / 100,
                                                }),
                                            )
                                        }
                                        className="flex-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                                    >
                                        Start PWM
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => act(() => api.post(`/pins/${selected.bcm}/pwm`, { stop: true }))}
                                        className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700"
                                    >
                                        Stop
                                    </button>
                                </div>
                            </div>

                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    onClick={() =>
                                        act(() => api.post(`/pins/${selected.bcm}/pulse`, { duration_ms: 350 }))
                                    }
                                    className="flex-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                                >
                                    Pulse 350 ms
                                </button>
                                <button
                                    type="button"
                                    onClick={() => act(() => api.post(`/pins/${selected.bcm}/press`))}
                                    className="flex-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
                                >
                                    Simulate a press
                                </button>
                            </div>

                            <form
                                className="flex gap-2"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    act(async () => {
                                        await api.post(`/pins/${selected.bcm}/mode`, {
                                            mode: selected.mode === 'output' ? 'output' : 'input',
                                            label: labelInput,
                                        });
                                        setLabelInput('');
                                    });
                                }}
                            >
                                <label htmlFor="pin-label" className="sr-only">
                                    New label for GPIO {selected.bcm}
                                </label>
                                <input
                                    id="pin-label"
                                    type="text"
                                    value={labelInput}
                                    onChange={(e) => setLabelInput(e.target.value)}
                                    placeholder={`Rename GPIO ${selected.bcm}`}
                                    className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-white placeholder:text-zinc-500"
                                />
                                <button
                                    type="submit"
                                    disabled={labelInput.trim() === ''}
                                    className="rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                                >
                                    Save label
                                </button>
                            </form>
                        </div>
                    )}

                    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
                        <h3 className="text-sm font-semibold text-zinc-200">Events</h3>
                        <ol className="mt-2.5 max-h-56 space-y-1 overflow-y-auto font-mono text-[11px]">
                            {events.length === 0 && <li className="text-zinc-500">No events yet.</li>}
                            {events.slice(0, 15).map((ev) => (
                                <li key={ev.id} className="flex gap-2 text-zinc-300">
                                    <time className="shrink-0 text-zinc-500">{formatTime(ev.timestamp_ms)}</time>
                                    {ev.name && <span className="shrink-0 text-orange-200">{ev.name}</span>}
                                    <span className="truncate">{ev.message}</span>
                                </li>
                            ))}
                        </ol>
                    </div>
                </section>
            </div>
        </Layout>
    );
}
