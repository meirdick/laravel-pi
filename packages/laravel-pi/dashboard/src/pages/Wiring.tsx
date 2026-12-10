import { type ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import DiagramCanvas, { type DiagramSelection } from '../components/DiagramCanvas';
import DriftNotice, { appPartsOf } from '../components/DriftNotice';
import { Layout } from '../components/Layout';
import { useAction } from '../components/ui';
import { config } from '../lib/config';
import {
    type Diagram,
    type DiagramPart,
    analyzeDiagram,
    compareWiring,
    parseDiagram,
    sameDiagram,
    splitRef,
    stringifyDiagram,
} from '../lib/diagram';
import { PALETTE, PI_HEADER, partDef, piPhysical } from '../lib/diagram-parts';
import { diagramBounds as diagramBoundsOf } from '../lib/diagram-svg';
import type { PiState } from '../lib/gpio';
import { useDiagram } from '../lib/use-diagram';

interface Props {
    state: PiState;
    connected: boolean;
}

const COLORS = ['black', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'white'];

/** A Pi and a half breadboard: where a new diagram starts. */
export const STARTER: Diagram = {
    version: 1,
    editor: 'laravel-pi',
    parts: [
        { id: 'bb1', type: 'wokwi-breadboard-half', left: 0, top: 0, rotate: 0, attrs: {} },
        { id: 'pi', type: 'board-raspberry-pi', left: -10, top: 250, rotate: 0, attrs: { model: '4' } },
    ],
    connections: [],
};

/** Black from ground, red from power, orange from anything else. */
function colorFor(diagram: Diagram, ref: string): string {
    const [id, name] = splitRef(ref);
    const part = diagram.parts.find((p) => p.id === id);
    if (part?.type === 'board-raspberry-pi') {
        const physical = piPhysical(name);
        const kind = physical ? PI_HEADER[physical - 1].kind : null;
        if (kind === 'ground') return 'black';
        if (kind === '3v3' || kind === '5v') return 'red';
    }
    if (/^(GND|C|1)$/.test(name) || /(^|\.)(tn|bn)\./.test(`.${name}`)) return 'black';
    if (/^(VCC|V\+|3V3)$/.test(name) || /^(tp|bp)\./.test(name)) return 'red';
    return 'orange';
}

function nextId(diagram: Diagram, type: string): string {
    const base = { 'wokwi-led': 'led', 'wokwi-resistor': 'r', 'wokwi-pushbutton': 'button', 'wokwi-buzzer': 'buzzer', 'wokwi-relay-module': 'relay', 'wokwi-pir-motion-sensor': 'motion', 'wokwi-photoresistor-sensor': 'light', 'wokwi-servo': 'servo', 'board-ssd1306': 'screen', 'board-bme280': 'room', 'board-ds18b20': 'water', 'board-raspberry-pi': 'pi' }[type] ?? 'bb';
    for (let n = 1; ; n++) {
        const id = `${base}${n}`;
        if (!diagram.parts.some((p) => p.id === id)) return id;
    }
}

function download(name: string, text: string) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
}

/** Unsaved changes stay in this browser, so a reload or a trip to another page keeps them. */
const DRAFT_KEY = `laravel-pi:wiring-draft:${config.name}`;
const HISTORY = 100;

function readDraft(): Diagram | null {
    try {
        const parsed = parseDiagram(localStorage.getItem(DRAFT_KEY) ?? '');
        return parsed.ok ? parsed.diagram : null;
    } catch {
        return null;
    }
}

export default function Wiring({ state, connected }: Props) {
    const stored = useDiagram();
    const [draft, setDraft] = useState<Diagram | null>(null);
    const [past, setPast] = useState<Diagram[]>([]);
    const [future, setFuture] = useState<Diagram[]>([]);
    const [selection, setSelection] = useState<DiagramSelection>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const { busy, error, run } = useAction();
    const fileRef = useRef<HTMLInputElement>(null);

    const shown = stored.diagram ?? STARTER;

    // Start from the unsaved draft, if this browser has one.
    useEffect(() => {
        if (stored.loading || draft) return;
        const kept = readDraft();
        if (kept && !sameDiagram(kept, shown)) {
            setDraft(kept);
            setNotice('Restored the changes you had not saved yet.');
        } else {
            setDraft(shown);
        }
    }, [stored.loading, draft, shown]);

    const diagram = draft ?? shown;
    const dirty = useMemo(() => draft !== null && !sameDiagram(draft, shown), [draft, shown]);

    useEffect(() => {
        if (!draft) return;
        if (dirty) localStorage.setItem(DRAFT_KEY, stringifyDiagram(draft));
        else localStorage.removeItem(DRAFT_KEY);
    }, [draft, dirty]);

    useEffect(() => {
        if (!dirty) return;
        const warn = (e: BeforeUnloadEvent) => e.preventDefault();
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);

    const analysis = useMemo(() => analyzeDiagram(diagram), [diagram]);
    const matches = useMemo(
        () => compareWiring(analysis.parts, appPartsOf(state.wiring, state.devices)),
        [analysis.parts, state.wiring, state.devices],
    );

    /** A new version of the diagram. `coalesce` folds it into the last undo step, as while dragging. */
    function change(next: Diagram, coalesce = false) {
        if (!coalesce) {
            setPast((p) => [...p, diagram].slice(-HISTORY));
            setFuture([]);
        }
        setDraft(next);
        setNotice(null);
    }

    function undo() {
        const previous = past.at(-1);
        if (!previous) return;
        setPast(past.slice(0, -1));
        setFuture([diagram, ...future]);
        setDraft(previous);
        setSelection(null);
    }

    function redo() {
        const next = future[0];
        if (!next) return;
        setFuture(future.slice(1));
        setPast([...past, diagram]);
        setDraft(next);
        setSelection(null);
    }

    function addPart(type: string) {
        const box = diagramBoundsOf(diagram);
        const part: DiagramPart = {
            id: nextId(diagram, type),
            type,
            left: Math.round(box.x + box.w + 30),
            top: Math.round(box.y + 20),
            rotate: 0,
            attrs: type === 'wokwi-led' ? { color: 'red' } : type === 'wokwi-resistor' ? { value: '330' } : {},
        };
        change({ ...diagram, parts: [...diagram.parts, part] });
        setSelection({ type: 'part', id: part.id });
    }

    function updatePart(id: string, patch: Partial<DiagramPart>) {
        const parts = diagram.parts.map((p) => (p.id === id ? { ...p, ...patch } : p));
        let connections = diagram.connections;
        if (patch.id && patch.id !== id) {
            const rename = (ref: string) => (splitRef(ref)[0] === id ? `${patch.id}:${splitRef(ref)[1]}` : ref);
            connections = connections.map(([a, b, c, r]) => [rename(a), rename(b), c, r]);
            setSelection({ type: 'part', id: patch.id });
        }
        change({ ...diagram, parts, connections });
    }

    function removeSelected() {
        if (selection?.type === 'part') {
            change({
                ...diagram,
                parts: diagram.parts.filter((p) => p.id !== selection.id),
                connections: diagram.connections.filter(
                    ([a, b]) => splitRef(a)[0] !== selection.id && splitRef(b)[0] !== selection.id,
                ),
            });
        } else if (selection?.type === 'wire') {
            change({ ...diagram, connections: diagram.connections.filter((_, i) => i !== selection.index) });
        }
        setSelection(null);
    }

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
            const mod = e.ctrlKey || e.metaKey;
            if (!typing && mod && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) redo();
                else undo();
                return;
            }
            if (!typing && mod && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                redo();
                return;
            }
            if (mod) return;
            if (!typing && (e.key === 'Delete' || e.key === 'Backspace') && selection) {
                e.preventDefault();
                removeSelected();
            }
            if (!typing && e.key.toLowerCase() === 'r' && selection?.type === 'part') {
                const part = diagram.parts.find((p) => p.id === selection.id);
                if (part) updatePart(part.id, { rotate: (part.rotate + 90) % 360 });
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    });

    async function upload(e: ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        const parsed = parseDiagram(await file.text());
        if (!parsed.ok) {
            setNotice(parsed.error);
            return;
        }
        change(parsed.diagram);
        setSelection(null);
        setNotice(`Opened ${file.name}. Save it to show it on the Board page.`);
    }

    const selectedPart = selection?.type === 'part' ? diagram.parts.find((p) => p.id === selection.id) : undefined;
    const selectedWire = selection?.type === 'wire' ? diagram.connections[selection.index] : undefined;
    const errors = analysis.problems.filter((p) => p.level === 'error');
    const warnings = analysis.problems.filter((p) => p.level === 'warning');

    const button = 'rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-50';

    return (
        <Layout current="wiring" title="Wiring" telemetry={state.telemetry} connected={connected} wide>
            <div className="mb-4 flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    disabled={!dirty || busy !== null}
                    onClick={() =>
                        run('save', async () => {
                            await stored.save(diagram);
                            setNotice('Saved on the Pi. The Board page draws this diagram now.');
                        })
                    }
                    className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white transition hover:bg-brand-dark disabled:opacity-50"
                >
                    {dirty ? 'Save to the Pi' : 'Saved'}
                </button>
                <button type="button" className={button} disabled={past.length === 0} onClick={undo} title="Ctrl+Z">
                    Undo
                </button>
                <button type="button" className={button} disabled={future.length === 0} onClick={redo} title="Ctrl+Shift+Z">
                    Redo
                </button>
                {dirty && (
                    <button
                        type="button"
                        className={button}
                        onClick={() => {
                            change(shown);
                            setSelection(null);
                            setNotice('Threw away your changes. Undo brings them back.');
                        }}
                    >
                        Discard changes
                    </button>
                )}
                <button type="button" className={button} onClick={() => fileRef.current?.click()}>
                    Upload diagram.json
                </button>
                <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={upload} />
                <button type="button" className={button} onClick={() => download('diagram.json', stringifyDiagram(diagram))}>
                    Download diagram.json
                </button>
                <button
                    type="button"
                    className={button}
                    onClick={() => {
                        change(STARTER);
                        setSelection(null);
                    }}
                >
                    New
                </button>
                <span className="text-xs text-zinc-500">
                    {dirty
                        ? 'You have changes that are not saved on the Pi yet.'
                        : stored.source === 'saved'
                          ? 'Showing the diagram saved on this Pi.'
                          : stored.source === 'app'
                            ? 'Showing diagram.json from the app folder.'
                            : 'No diagram yet. Draw one, or upload one from Wokwi.'}
                </span>
            </div>

            {stored.differsFromApp && (
                <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-sky-500/10 px-4 py-3 text-xs ring-1 ring-sky-500/30">
                    <p className="min-w-0 flex-1 text-sky-100">
                        {stored.app
                            ? 'This Pi shows its own saved diagram, not the app’s diagram.json. To keep it with your code, download it into the app folder. Or go back to the app’s version.'
                            : 'This Pi shows its own saved diagram, and the app has no diagram.json. To keep it with your code, download it into the app folder.'}
                    </p>
                    <button
                        type="button"
                        className={button}
                        onClick={() => stored.diagram && download('diagram.json', stringifyDiagram(stored.diagram))}
                    >
                        Download it for the app folder
                    </button>
                    <button
                        type="button"
                        className={button}
                        disabled={busy !== null}
                        onClick={() =>
                            run('reset', async () => {
                                const next = await stored.reset();
                                change(next ?? STARTER);
                                setSelection(null);
                                setNotice(
                                    stored.app
                                        ? 'Now showing the app’s diagram.json. Undo brings back the Pi’s version in the editor.'
                                        : 'Removed the Pi’s diagram.',
                                );
                            })
                        }
                    >
                        {stored.app ? 'Use the app’s version' : 'Remove it'}
                    </button>
                </div>
            )}

            <DriftNotice className="mb-4" mismatches={matches.filter((m) => m.status !== 'same')} />

            {(notice || error || stored.error) && (
                <p role="status" className="mb-4 rounded-lg bg-zinc-900 px-3 py-2 text-xs text-zinc-300 ring-1 ring-zinc-800">
                    {error ?? stored.error ?? notice}
                </p>
            )}

            <div className="grid gap-5 lg:grid-cols-12">
                <div className="space-y-3 lg:col-span-8">
                    <div className="flex flex-wrap gap-1.5" aria-label="Add a part">
                        {PALETTE.map((type) => (
                            <button key={type} type="button" className={button} onClick={() => addPart(type)}>
                                + {partDef(type).title}
                            </button>
                        ))}
                    </div>
                    <section aria-label="Wiring editor" className="overflow-hidden rounded-2xl ring-1 ring-zinc-800">
                        <DiagramCanvas
                            diagram={diagram}
                            derived={analysis.parts}
                            label="Wiring editor"
                            edit
                            bin
                            selection={selection}
                            onSelect={setSelection}
                            onChange={change}
                            wireColor={(from) => colorFor(diagram, from)}
                        />
                        <p className="border-t border-zinc-800 bg-zinc-900/80 px-4 py-2.5 text-xs leading-relaxed text-zinc-400">
                            Drag a part onto the breadboard: its legs drop into the holes. Click a pin, then another pin, to
                            draw a wire (Esc cancels). To remove a part, drag it onto the bin, or select it and press Delete.
                            R rotates a part.
                        </p>
                    </section>
                </div>

                <aside className="space-y-4 lg:col-span-4">
                    {selectedPart && (
                        <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
                            <h2 className="text-sm font-semibold text-white">{partDef(selectedPart.type).title}</h2>
                            <label className="block text-xs text-zinc-400">
                                Name (used in src/hardware.rs)
                                <input
                                    key={selectedPart.id}
                                    defaultValue={selectedPart.id}
                                    onBlur={(e) => {
                                        const id = e.target.value.trim();
                                        if (id && id !== selectedPart.id && !diagram.parts.some((p) => p.id === id)) {
                                            updatePart(selectedPart.id, { id });
                                        } else e.target.value = selectedPart.id;
                                    }}
                                    className="mt-1 w-full rounded-md bg-zinc-950 px-2 py-1.5 font-mono text-xs text-zinc-100 ring-1 ring-zinc-700"
                                />
                            </label>
                            {selectedPart.type === 'wokwi-led' && (
                                <label className="block text-xs text-zinc-400">
                                    Color
                                    <select
                                        value={String(selectedPart.attrs.color ?? 'red')}
                                        onChange={(e) =>
                                            updatePart(selectedPart.id, { attrs: { ...selectedPart.attrs, color: e.target.value } })
                                        }
                                        className="mt-1 w-full rounded-md bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100 ring-1 ring-zinc-700"
                                    >
                                        {['red', 'green', 'yellow', 'blue', 'white', 'orange', 'purple'].map((c) => (
                                            <option key={c}>{c}</option>
                                        ))}
                                    </select>
                                </label>
                            )}
                            {selectedPart.type === 'wokwi-resistor' && (
                                <label className="block text-xs text-zinc-400">
                                    Value (Ω)
                                    <input
                                        key={`${selectedPart.id}-value`}
                                        defaultValue={String(selectedPart.attrs.value ?? '330')}
                                        onBlur={(e) =>
                                            updatePart(selectedPart.id, { attrs: { ...selectedPart.attrs, value: e.target.value } })
                                        }
                                        className="mt-1 w-full rounded-md bg-zinc-950 px-2 py-1.5 font-mono text-xs text-zinc-100 ring-1 ring-zinc-700"
                                    />
                                </label>
                            )}
                            {selectedPart.type === 'board-raspberry-pi' && (
                                <label className="block text-xs text-zinc-400">
                                    Model
                                    <select
                                        value={String(selectedPart.attrs.model ?? '4')}
                                        onChange={(e) =>
                                            updatePart(selectedPart.id, { attrs: { ...selectedPart.attrs, model: e.target.value } })
                                        }
                                        className="mt-1 w-full rounded-md bg-zinc-950 px-2 py-1.5 text-xs text-zinc-100 ring-1 ring-zinc-700"
                                    >
                                        <option value="4">Pi 4</option>
                                        <option value="5">Pi 5</option>
                                        <option value="3">Pi 3</option>
                                        <option value="zero">Pi Zero 2 W</option>
                                    </select>
                                </label>
                            )}
                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    className={button}
                                    onClick={() => updatePart(selectedPart.id, { rotate: (selectedPart.rotate + 90) % 360 })}
                                >
                                    Rotate
                                </button>
                                <button type="button" className={button} onClick={removeSelected}>
                                    Delete
                                </button>
                            </div>
                        </div>
                    )}

                    {selectedWire && selection?.type === 'wire' && (
                        <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
                            <h2 className="text-sm font-semibold text-white">Wire</h2>
                            <p className="font-mono text-xs text-zinc-400">
                                {selectedWire[0]} → {selectedWire[1]}
                            </p>
                            <div className="flex flex-wrap gap-1.5" aria-label="Wire color">
                                {COLORS.map((c) => (
                                    <button
                                        key={c}
                                        type="button"
                                        aria-label={c}
                                        aria-pressed={selectedWire[2] === c}
                                        onClick={() =>
                                            change({
                                                ...diagram,
                                                connections: diagram.connections.map((w, i) =>
                                                    i === selection.index ? [w[0], w[1], c, w[3]] : w,
                                                ),
                                            })
                                        }
                                        className="h-6 w-6 rounded-full ring-1 ring-zinc-600 aria-pressed:ring-2 aria-pressed:ring-white"
                                        style={{ background: c === 'black' ? '#26272b' : c }}
                                    />
                                ))}
                            </div>
                            <button type="button" className={button} onClick={removeSelected}>
                                Delete wire
                            </button>
                        </div>
                    )}

                    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
                        <h2 className="text-sm font-semibold text-white">Wiring check</h2>
                        {analysis.problems.length === 0 ? (
                            <p className="mt-2 text-xs text-emerald-300">
                                {analysis.parts.length ? 'No problems found.' : 'Add a part and wire it to the Pi.'}
                            </p>
                        ) : (
                            <ul className="mt-2 space-y-1.5 text-xs">
                                {[...errors, ...warnings].map((p, i) => (
                                    <li key={i} className={p.level === 'error' ? 'text-red-300' : 'text-amber-300'}>
                                        {p.level === 'error' ? 'Error: ' : ''}
                                        {p.message}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>

                    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
                        <div className="flex items-center justify-between">
                            <h2 className="text-sm font-semibold text-white">src/hardware.rs</h2>
                            <button
                                type="button"
                                className="text-xs text-zinc-400 hover:text-white"
                                onClick={() => void navigator.clipboard?.writeText(analysis.code)}
                            >
                                Copy
                            </button>
                        </div>
                        <pre className="mt-2 overflow-x-auto rounded-lg bg-zinc-950 px-3 py-2 text-[11px] leading-relaxed text-zinc-300 ring-1 ring-zinc-800">
                            <code>{analysis.code}</code>
                        </pre>
                        {matches.length > 0 && (
                            <ul className="mt-3 space-y-1 text-xs">
                                {matches.map((m) => (
                                    <li key={m.name} className="flex gap-2">
                                        <span
                                            aria-hidden
                                            className={
                                                m.status === 'same'
                                                    ? 'text-emerald-400'
                                                    : m.status === 'different'
                                                      ? 'text-red-400'
                                                      : 'text-amber-400'
                                            }
                                        >
                                            {m.status === 'same' ? '✓' : m.status === 'different' ? '✗' : '•'}
                                        </span>
                                        <span className="text-zinc-300">
                                            <span className="font-mono">{m.name}</span>: {m.message}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </aside>
            </div>
        </Layout>
    );
}
