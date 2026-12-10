import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { type Device, type DeviceControl } from '../lib/gpio';
import { Button, Card } from './ui';

/** The chart keeps this many values, in the browser. */
const CHART_POINTS = 60;

/**
 * An action gives the new state twice: in its answer and in its stream event.
 * The chart skips a value equal to the last one that comes this soon after it.
 */
const SAME_READING_MS = 1000;

type Run = (key: string, fn: () => Promise<unknown>) => Promise<void>;

interface Props {
    device: Device;
    /** Physical header pin of a GPIO, for the caption. */
    physicalOf: (bcm: number) => number | undefined;
    busy: string | null;
    run: Run;
    /** Show the state that an action returned. */
    onState: (name: string, state: unknown) => void;
}

/** A card for a device, drawn from the controls of its `Card`. */
export default function DeviceCard({ device, physicalOf, busy, run, onState }: Props) {
    const state = device.state ?? {};
    const where = [
        ...device.pins.map((bcm) => {
            const physical = physicalOf(bcm);
            return `GPIO ${bcm}${physical ? ` · pin ${physical}` : ''}`;
        }),
        ...(device.bus ? [device.bus] : []),
    ];

    /** Runs the action. `true` when it worked; `run` shows the error. */
    const act = async (control: string, action: string, input: Record<string, unknown>) => {
        let done = false;
        await run(`device-${device.name}-${control}`, async () => {
            const res = await api.post<{ state?: unknown }>(
                `/devices/${encodeURIComponent(device.name)}/${encodeURIComponent(action)}`,
                input,
            );
            if (res?.state !== undefined) onState(device.name, res.state);
            done = true;
        });
        return done;
    };
    const isBusy = (control: string) => busy === `device-${device.name}-${control}`;

    return (
        <Card className="flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs text-zinc-400">{[...where, device.kind].join(' · ')}</span>
            </div>
            <h2 className="mt-2 truncate text-lg font-semibold text-white">{device.label || device.name}</h2>
            <p className="mt-1 truncate font-mono text-xs text-zinc-500">{device.name}</p>

            {device.error && (
                <p role="alert" className="mt-3 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-200">
                    {device.error}
                </p>
            )}

            <div className="mt-4 space-y-3">
                {device.card.controls.map((control, i) => (
                    <Control
                        key={`${control.type}-${i}`}
                        control={control}
                        state={state}
                        stateObject={device.state}
                        isBusy={isBusy}
                        act={act}
                    />
                ))}
            </div>
        </Card>
    );
}

function Control({
    control,
    state,
    stateObject,
    isBusy,
    act,
}: {
    control: DeviceControl;
    state: Record<string, unknown>;
    stateObject: Device['state'];
    isBusy: (control: string) => boolean;
    act: (control: string, action: string, input: Record<string, unknown>) => Promise<boolean>;
}) {
    switch (control.type) {
        case 'reading':
            return <Reading name={control.key} value={state[control.key]} unit={control.unit} />;
        case 'chart':
            return <Chart name={control.key} value={state[control.key]} stateObject={stateObject} />;
        case 'switch':
            return (
                <Switch
                    label={control.label}
                    on={state[control.key] === true}
                    disabled={isBusy(`switch-${control.key}`)}
                    onToggle={(on) => act(`switch-${control.key}`, 'set', { [control.key]: on })}
                />
            );
        case 'slider':
            return (
                <Slider
                    control={control}
                    value={state[control.key]}
                    onSend={(value) => act(`slider-${control.key}`, 'set', { [control.key]: value })}
                />
            );
        case 'text':
            return (
                <TextBox
                    label={control.label}
                    value={state[control.key]}
                    disabled={isBusy(`text-${control.key}`)}
                    onSend={(text) => act(`text-${control.key}`, 'set', { [control.key]: text })}
                />
            );
        case 'button':
            return (
                <Button
                    className="w-full"
                    disabled={isBusy(`button-${control.action}`)}
                    onClick={() => act(`button-${control.action}`, control.action, {})}
                >
                    {control.label}
                </Button>
            );
    }
}

/** `"temperature"` -> `"Temperature"`. */
function title(key: string): string {
    const text = key.replace(/[_-]/g, ' ');
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatValue(value: unknown, unit: string): string {
    if (value === null || value === undefined || value === '') return 'Not set';
    if (typeof value === 'number') {
        const text = Number.isInteger(value) ? String(value) : value.toFixed(1);
        return unit ? `${text} ${unit}` : text;
    }
    if (typeof value === 'boolean') return value ? 'On' : 'Off';
    if (typeof value === 'string') return unit ? `${value} ${unit}` : value;
    return JSON.stringify(value);
}

function Reading({ name, value, unit }: { name: string; value: unknown; unit: string }) {
    return (
        <div className="flex items-baseline justify-between gap-3">
            <span className="text-xs font-medium text-zinc-400">{title(name)}</span>
            <span className="truncate font-mono text-base font-semibold tabular-nums text-white">
                {formatValue(value, unit)}
            </span>
        </div>
    );
}

/** A sparkline of the last 60 values. The browser keeps them, so a reload starts again. */
function Chart({ name, value, stateObject }: { name: string; value: unknown; stateObject: Device['state'] }) {
    const [values, setValues] = useState<number[]>([]);
    const last = useRef<{ value: number; at: number } | null>(null);

    // Each new state object is one reading, also when the value did not change,
    // except the same value again within SAME_READING_MS.
    useEffect(() => {
        if (typeof value !== 'number') return;
        const now = Date.now();
        if (last.current && last.current.value === value && now - last.current.at < SAME_READING_MS) return;
        last.current = { value, at: now };
        setValues((prev) => [...prev, value].slice(-CHART_POINTS));
    }, [stateObject]);

    const width = 240;
    const height = 48;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const points = values
        .map((v, i) => {
            const x = values.length === 1 ? width : (i / (values.length - 1)) * width;
            const y = height - 4 - ((v - min) / span) * (height - 8);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');

    return (
        <div className="rounded-lg bg-zinc-950/70 px-3 py-2">
            <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500">
                <span>{title(name)}, last {CHART_POINTS} values</span>
                {values.length > 0 && (
                    <span className="font-mono tabular-nums">
                        {formatValue(min, '')} to {formatValue(max, '')}
                    </span>
                )}
            </div>
            {values.length < 2 ? (
                <p className="py-3 text-center text-[11px] text-zinc-500">Waiting for more values.</p>
            ) : (
                <svg
                    viewBox={`0 0 ${width} ${height}`}
                    preserveAspectRatio="none"
                    className="mt-1 block h-12 w-full text-brand"
                    role="img"
                    aria-label={`${title(name)}: ${values.length} values, from ${formatValue(min, '')} to ${formatValue(max, '')}`}
                >
                    <polyline
                        points={points}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        vectorEffect="non-scaling-stroke"
                    />
                </svg>
            )}
        </div>
    );
}

function Switch({
    label,
    on,
    disabled,
    onToggle,
}: {
    label: string;
    on: boolean;
    disabled: boolean;
    onToggle: (on: boolean) => void;
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onToggle(!on)}
            className="flex w-full items-center justify-between gap-3 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
            <span>{label}</span>
            <span
                aria-hidden
                className={`relative h-5 w-9 shrink-0 rounded-full transition ${on ? 'bg-emerald-500' : 'bg-zinc-600'}`}
            >
                <span
                    className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-[left] ${on ? 'left-4.5' : 'left-0.5'}`}
                />
            </span>
        </button>
    );
}

/**
 * Sends the value once, when you release the slider (the native `change`
 * event), not while you drag it. A cancelled touch or a blur sends a value
 * that is not sent yet. It stays enabled while it sends, so keyboard focus
 * stays on it.
 */
function Slider({
    control,
    value,
    onSend,
}: {
    control: Extract<DeviceControl, { type: 'slider' }>;
    value: unknown;
    onSend: (value: number) => Promise<boolean>;
}) {
    const [draft, setDraft] = useState<number | null>(null);
    const current = typeof value === 'number' ? value : control.min;
    const shown = draft ?? current;
    const step = control.max - control.min > 10 ? 1 : 0.1;

    const input = useRef<HTMLInputElement>(null);
    /** The value moved to but not sent yet. */
    const pending = useRef<number | null>(null);
    const send = useRef(onSend);
    useEffect(() => {
        send.current = onSend;
    }, [onSend]);

    // React's onChange fires on each move of a range input. The native
    // `change` event fires once, when the user lets go.
    useEffect(() => {
        const el = input.current;
        if (!el) return;
        const commit = () => {
            const next = pending.current;
            if (next === null) return;
            pending.current = null;
            void send.current(next).finally(() => {
                if (pending.current === null) setDraft(null);
            });
        };
        const events = ['change', 'pointercancel', 'blur'] as const;
        events.forEach((name) => el.addEventListener(name, commit));
        return () => events.forEach((name) => el.removeEventListener(name, commit));
    }, []);

    return (
        <label className="block">
            <span className="flex items-baseline justify-between gap-3 text-xs font-medium text-zinc-400">
                <span>{control.label}</span>
                <span className="font-mono tabular-nums text-zinc-200">{formatValue(shown, control.unit)}</span>
            </span>
            <input
                type="range"
                min={control.min}
                max={control.max}
                step={step}
                value={shown}
                ref={input}
                onChange={(e) => {
                    const next = Number(e.target.value);
                    pending.current = next;
                    setDraft(next);
                }}
                className="mt-2 w-full accent-brand"
            />
        </label>
    );
}

function TextBox({
    label,
    value,
    disabled,
    onSend,
}: {
    label: string;
    value: unknown;
    disabled: boolean;
    onSend: (text: string) => Promise<boolean>;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const current = typeof value === 'string' ? value : value == null ? '' : String(value);
    const shown = draft ?? current;

    return (
        <form
            onSubmit={(e) => {
                e.preventDefault();
                void onSend(shown).then((done) => done && setDraft(null));
            }}
        >
            <label className="block text-xs font-medium text-zinc-400">
                {label}
                <textarea
                    rows={Math.min(4, Math.max(1, shown.split('\n').length))}
                    value={shown}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit();
                    }}
                    className="mt-1 block w-full resize-y rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 focus:border-brand focus:outline-none"
                />
            </label>
            <Button type="submit" variant="primary" className="mt-2 w-full" disabled={disabled || draft === null}>
                Send
            </Button>
        </form>
    );
}
