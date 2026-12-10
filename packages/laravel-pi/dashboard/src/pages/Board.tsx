import { useMemo, useState } from 'react';
import BoardScene, { type Selection } from '../components/BoardScene';
import DeclareHint from '../components/DeclareHint';
import DiagramCanvas, { type DiagramSelection } from '../components/DiagramCanvas';
import DriftNotice, { drift } from '../components/DriftNotice';
import { analyzeDiagram } from '../lib/diagram';
import { Link } from '../lib/router';
import { useDiagram } from '../lib/use-diagram';
import { Layout } from '../components/Layout';
import PiBoard, { boardViewBox } from '../components/PiBoard';
import { RecentEvents, useAction } from '../components/ui';
import { api } from '../lib/api';
import { boardFor } from '../lib/board';
import {
    type Part,
    type PiState,
    type Telemetry,
    KIND_LABEL,
    partAction,
    partActive,
    partCode,
    partExtras,
    partStateLabel,
    useHeld,
} from '../lib/gpio';

interface Props {
    state: PiState;
    connected: boolean;
    setTelemetry: (telemetry: Telemetry) => void;
}

interface Action {
    label: string;
    run: () => Promise<unknown>;
    primary?: boolean;
}

interface Detail {
    title: string;
    where: string;
    state: string;
    active: boolean;
    code?: string;
    codeNote?: string;
    actions: Action[];
}

export default function Board({ state, connected, setTelemetry }: Props) {
    const { pins, header, telemetry, events, wiring } = state;
    const [selection, setSelection] = useState<Selection>(() =>
        wiring.length > 0 ? { type: 'part', name: wiring[0].name } : { type: 'act' },
    );
    const { busy, error, run } = useAction();
    const board = boardFor(telemetry.board_model);
    const stored = useDiagram();
    // While a course lesson is open, the Board shows its drawing, unless the learner picks their own.
    const [mine, setMine] = useState(false);
    const lesson = stored.lesson?.diagram && !mine ? stored.lesson : null;
    const shown = lesson?.diagram ?? stored.diagram;
    const derived = useMemo(() => (shown ? analyzeDiagram(shown).parts : []), [shown]);
    const mismatches = useMemo(
        () => (shown ? drift(derived, wiring, state.devices) : []),
        [shown, derived, wiring, state.devices],
    );

    // A diagram part selects the declared part on its pin, so the panel can use it.
    function selectDiagramPart(sel: DiagramSelection) {
        if (sel?.type !== 'part') return;
        const d = derived.find((p) => p.id === sel.id);
        const part = d && (wiring.find((p) => p.name === d.name) ?? wiring.find((p) => p.pin === d.bcm));
        if (part) setSelection({ type: 'part', name: part.name });
    }

    const byBcm = new Map(pins.map((p) => [p.bcm, p]));
    const physicalOf = (bcm: number) => header.find((h) => h.bcm === bcm)?.physical;
    const selectedPart = selection.type === 'part' ? wiring.find((p) => p.name === selection.name) : undefined;
    const selectedPin = selectedPart ? byBcm.get(selectedPart.pin) : undefined;
    // Keep a chime or a press visible in the panel too.
    const partOn = useHeld(
        selectedPart ? partActive(selectedPart, selectedPin) : false,
        selectedPart?.kind === 'buzzer' ? 500 : selectedPart?.kind === 'button' ? 300 : 0,
    );

    const toggleAct = async () => {
        const res = await api.post<{ on: boolean; telemetry?: Telemetry }>('/onboard-led/toggle');
        if (res?.telemetry) setTelemetry(res.telemetry);
    };

    function activate(part: Part) {
        const action = partAction(part, partActive(part, byBcm.get(part.pin)));
        if (action) void run('busy', action.run);
    }

    function detailFor(sel: Selection): Detail {
        if (sel.type === 'act') {
            return {
                title: 'ACT LED',
                where: telemetry.onboard_led_available ? 'On the board, /sys/class/leds/ACT' : 'Simulated on this machine',
                state: telemetry.onboard_led_on ? 'On' : 'Off',
                active: telemetry.onboard_led_on,
                code: 'gpio.onboard_led().toggle()?;',
                actions: [{ label: telemetry.onboard_led_on ? 'Turn off' : 'Turn on', run: toggleAct, primary: true }],
            };
        }

        if (sel.type === 'part') {
            const part = selectedPart;
            if (!part) return { title: 'Part not found', where: '', state: '', active: false, actions: [] };
            const main = partAction(part, partOn);
            const physical = physicalOf(part.pin);
            return {
                title: part.label || part.name,
                where: `${KIND_LABEL[part.kind]} on GPIO ${part.pin}${physical ? `, header pin ${physical}` : ''}${
                    part.active_low ? ', active low' : ''
                }`,
                state: partStateLabel(part, partOn, selectedPin),
                active: partOn,
                code: partCode(part),
                codeNote: 'Declared in src/hardware.rs',
                actions: [
                    ...(main ? [{ ...main, primary: true }] : []),
                    ...partExtras(part).map((extra) => ({ ...extra, primary: false })),
                ],
            };
        }

        const info = header.find((h) => h.physical === sel.physical);
        const snap = info?.bcm != null ? byBcm.get(info.bcm) : undefined;
        if (!info) return { title: 'Unknown pin', where: '', state: '', active: false, actions: [] };
        if (!snap) {
            return { title: info.name, where: `Header pin ${info.physical}`, state: info.alt, active: false, actions: [] };
        }
        const bcm = snap.bcm;
        const user = wiring.find((p) => p.pin === bcm) ?? state.devices.find((d) => d.pins.includes(bcm));
        return {
            title: snap.label,
            where: `GPIO ${bcm}, header pin ${info.physical}. ${info.alt}${user ? `. Used by ${user.label || user.name}` : ''}`,
            state: `${snap.mode} ${snap.level}${snap.pwm ? `, ${Math.round(snap.pwm.frequency_hz)} Hz` : ''}`,
            active: snap.level === 'high',
            code: `gpio.pin(${bcm}).toggle()?;`,
            actions: [
                { label: 'Toggle', run: () => api.post(`/pins/${bcm}/toggle`), primary: true },
                { label: 'Set high', run: () => api.post(`/pins/${bcm}/write`, { level: 'high' }) },
                { label: 'Set low', run: () => api.post(`/pins/${bcm}/write`, { level: 'low' }) },
            ],
        };
    }

    const detail = detailFor(selection);

    return (
        <Layout current="board" title="Board" telemetry={telemetry} connected={connected} wide>
            {stored.lesson?.diagram && (
                <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm text-sky-100">
                    <p>
                        {lesson ? 'Showing the wiring for ' : 'The course has '}
                        <a href={stored.lesson.url} target="_blank" rel="noreferrer" className="font-semibold underline">
                            {stored.lesson.title}
                        </a>
                        {lesson ? ', the lesson open in the course.' : ' open.'}
                    </p>
                    <button
                        type="button"
                        onClick={() => setMine(!mine)}
                        className="rounded-lg border border-sky-400/40 px-3 py-1.5 text-xs font-medium hover:bg-sky-500/20"
                    >
                        {lesson ? 'Show my saved drawing' : "Show the lesson's drawing"}
                    </button>
                </div>
            )}
            <DriftNotice className="mb-5" mismatches={mismatches} editLink={!lesson} />
            <div className="grid gap-5 lg:grid-cols-12">
                <section
                    aria-label="Board"
                    className="self-start overflow-hidden rounded-2xl ring-1 ring-zinc-800 lg:col-span-8"
                >
                    {shown ? (
                        <DiagramCanvas
                            diagram={shown}
                            derived={derived}
                            label={`Wiring diagram: ${derived.map((d) => d.name).join(', ')}`}
                            pins={pins}
                            wiring={wiring}
                            devices={state.devices}
                            selection={null}
                            onSelect={selectDiagramPart}
                            onActivate={(id) => {
                                const d = derived.find((p) => p.id === id);
                                const part = d && wiring.find((p) => p.name === d.name || p.pin === d.bcm);
                                if (part) activate(part);
                            }}
                        />
                    ) : wiring.length > 0 ? (
                        <BoardScene
                            board={board}
                            pins={pins}
                            header={header}
                            telemetry={telemetry}
                            wiring={wiring}
                            selection={selection}
                            onSelect={setSelection}
                            onActivatePart={activate}
                            onToggleAct={() => void run('busy', toggleAct)}
                        />
                    ) : (
                        <PiBoard
                            board={board}
                            pins={pins}
                            header={header}
                            telemetry={telemetry}
                            selectedPin={selection.type === 'pin' ? selection.physical : null}
                            actSelected={selection.type === 'act'}
                            onSelectPin={(physical) => setSelection({ type: 'pin', physical })}
                            onSelectAct={() => setSelection({ type: 'act' })}
                            onToggleAct={() => void run('busy', toggleAct)}
                            label={`${board.name} with its 40-pin header`}
                            viewBox={boardViewBox(board.shape)}
                        />
                    )}
                    <div className="space-y-1 border-t border-zinc-800 bg-zinc-900/80 px-4 py-3 text-xs leading-relaxed text-zinc-400">
                        <p>
                            <span className="font-medium text-zinc-200">Pins:</span>{' '}
                            {telemetry.driver === 'mock'
                                ? 'simulated by the mock driver. Run the app on a Pi to use real pins.'
                                : 'live. Each pin in the header is read from the Pi.'}
                        </p>
                        {shown ? (
                            <p>
                                <span className="font-medium text-zinc-200">Drawing:</span> from{' '}
                                {lesson
                                    ? `the course lesson "${lesson.title}"`
                                    : stored.source === 'saved'
                                      ? 'the diagram saved on the Pi'
                                      : 'diagram.json in the app folder'}
                                .
                                Parts light up from their GPIO pins.{' '}
                                <Link to="/wiring" className="text-zinc-200 underline hover:text-white">
                                    Edit the wiring
                                </Link>
                            </p>
                        ) : (
                            wiring.length > 0 && (
                                <p>
                                    <span className="font-medium text-zinc-200">Parts:</span> drawn from the parts you
                                    declare in src/hardware.rs. The Pi cannot detect what is connected.{' '}
                                    <Link to="/wiring" className="text-zinc-200 underline hover:text-white">
                                        Draw your real wiring
                                    </Link>
                                </p>
                            )
                        )}
                    </div>
                    {wiring.length === 0 && (
                        <DeclareHint className="border-t border-zinc-800 bg-zinc-900/80 px-4 py-4" />
                    )}
                </section>

                <aside className="space-y-4 lg:col-span-4">
                    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5" aria-live="polite">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <h2 className="truncate text-lg font-semibold text-white">{detail.title}</h2>
                                <p className="mt-0.5 text-xs text-zinc-400">{detail.where}</p>
                            </div>
                            <span
                                className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${
                                    detail.active
                                        ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40'
                                        : 'bg-zinc-800 text-zinc-400 ring-1 ring-zinc-700'
                                }`}
                            >
                                {detail.state}
                            </span>
                        </div>

                        {detail.actions.length > 0 && (
                            <div className="mt-4 flex flex-wrap gap-2">
                                {detail.actions.map((action) => (
                                    <button
                                        key={action.label}
                                        type="button"
                                        disabled={busy !== null}
                                        onClick={() => run('busy', action.run)}
                                        className={`rounded-lg px-3 py-2 text-sm font-medium transition disabled:opacity-50 ${
                                            action.primary
                                                ? 'bg-brand text-white hover:bg-brand-dark'
                                                : 'border border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                                        }`}
                                    >
                                        {action.label}
                                    </button>
                                ))}
                            </div>
                        )}

                        {detail.code && (
                            <div className="mt-4">
                                {detail.codeNote && <p className="mb-1 text-[11px] text-zinc-500">{detail.codeNote}</p>}
                                <pre className="overflow-x-auto rounded-lg bg-zinc-950 px-3 py-2 text-[12px] leading-relaxed text-zinc-300 ring-1 ring-zinc-800">
                                    <code>{detail.code}</code>
                                </pre>
                            </div>
                        )}

                        {error && (
                            <p role="alert" className="mt-3 text-xs text-red-300">
                                {error}
                            </p>
                        )}
                    </div>

                    <p className="px-1 text-xs leading-relaxed text-zinc-500">
                        {shown
                            ? 'Click a part to see it here. Double-click it to use it. A wire shows a moving highlight while its pin is on.'
                            : wiring.length > 0
                            ? 'Click a part to use it. Click a header pin to drive it directly. A wire shows a moving highlight while its part is on.'
                            : 'Click a header pin to drive it. A pin glows while it is high. Click the ACT LED to toggle it.'}
                    </p>

                    <RecentEvents events={events} empty="No events yet. Click a part or a pin to start." />
                </aside>
            </div>
        </Layout>
    );
}
