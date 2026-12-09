import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, errorMessage, onLocked } from './api';
import { config, needsPairing } from './config';

export type PinMode = 'input' | 'output' | 'pwm';
export type Level = 'low' | 'high';
export type Pull = 'none' | 'up' | 'down';
export type Edge = 'rising' | 'falling' | 'both';

export interface PwmState {
    frequency_hz: number;
    duty_cycle: number;
}

export interface PinSnapshot {
    bcm: number;
    physical_pin: number;
    label: string;
    alt_function: string;
    mode: PinMode;
    level: Level;
    pull: Pull;
    pwm: PwmState | null;
    watching: Edge | null;
}

/** One of the 40 pins of the header. */
export interface HeaderPin {
    physical: number;
    bcm: number | null;
    name: string;
    kind: 'power_3v3' | 'power_5v' | 'ground' | 'gpio' | 'reserved';
    alt: string;
}

export interface Telemetry {
    board_model: string;
    driver: string;
    is_hardware: boolean;
    process_rss_mb: number;
    system_mem_used_mb: number;
    system_mem_total_mb: number;
    cpu_temp_c: number | null;
    uptime_seconds: number;
    load_average_1m: number;
    arch: string;
    onboard_led_available: boolean;
    onboard_led_on: boolean;
}

export interface GpioEvent {
    id: number;
    timestamp_ms: number;
    kind: string;
    pin: number | null;
    /** Wiring name of the pin, if a part uses it. */
    name: string | null;
    label: string;
    level: Level | null;
    mode: PinMode | null;
    pwm: PwmState | null;
    message: string;
    /** The new state of a device, for a `device` event. */
    state?: unknown;
}

export type PartKind = 'led' | 'button' | 'buzzer' | 'relay' | 'input' | 'output';

/** A part declared in `src/hardware.rs`. */
export interface Part {
    name: string;
    pin: number;
    kind: PartKind;
    label: string;
    active_low: boolean;
}

/** One control on a device card. A switch, slider, or text box sends `set` with `{key: value}`. */
export type DeviceControl =
    | { type: 'reading'; key: string; unit: string }
    | { type: 'chart'; key: string }
    | { type: 'switch'; key: string; label: string }
    | { type: 'slider'; key: string; label: string; min: number; max: number; unit: string }
    | { type: 'text'; key: string; label: string }
    | { type: 'button'; action: string; label: string };

/** A device declared in `src/hardware.rs`, such as `pins.servo("arm", 12)`. */
export interface Device {
    name: string;
    kind: string;
    label: string;
    pins: number[];
    /** A bus address for humans, such as "I2C 0x76". */
    bus: string | null;
    card: { controls: DeviceControl[] };
    state: Record<string, unknown> | null;
    /** Why the state could not be read. */
    error: string | null;
}

export interface PiState {
    pins: PinSnapshot[];
    header: HeaderPin[];
    wiring: Part[];
    devices: Device[];
    telemetry: Telemetry;
    events: GpioEvent[];
}

const MAX_EVENTS = 50;

/** Wait this long after the last pin event on a device pin, then read the device again. */
const DEVICE_REFRESH_MS = 200;

export type DashboardStatus =
    | { type: 'loading' }
    | { type: 'locked' }
    | { type: 'error'; message: string }
    | { type: 'ready'; state: PiState };

/**
 * Loads `/state`, then keeps it live from `/stream`.
 * Goes to `locked` when the API answers 401.
 */
export function useDashboard() {
    const [status, setStatus] = useState<DashboardStatus>(() =>
        needsPairing ? { type: 'locked' } : { type: 'loading' },
    );
    const [connected, setConnected] = useState(false);
    const ready = status.type === 'ready';
    const alive = useRef(true);
    // The stream handler reads the devices from here, not from a stale closure.
    const devices = useRef<Device[]>([]);
    useEffect(() => {
        if (status.type === 'ready') devices.current = status.state.devices;
    }, [status]);

    const load = useCallback(async () => {
        try {
            const state = await api.get<PiState>('/state');
            if (!alive.current) return;
            setStatus({
                type: 'ready',
                state: {
                    ...state,
                    wiring: state.wiring ?? [],
                    devices: state.devices ?? [],
                    events: (state.events ?? []).slice(0, MAX_EVENTS),
                },
            });
        } catch (err) {
            if (!alive.current) return;
            if (err instanceof ApiError && err.status === 401) {
                setStatus({ type: 'locked' });
            } else {
                setStatus((prev) => (prev.type === 'ready' ? prev : { type: 'error', message: errorMessage(err) }));
            }
        }
    }, []);

    useEffect(() => {
        alive.current = true;
        const off = onLocked(() => setStatus({ type: 'locked' }));
        if (!needsPairing) void load();
        return () => {
            alive.current = false;
            off();
        };
    }, [load]);

    const retry = useCallback(() => {
        setStatus({ type: 'loading' });
        void load();
    }, [load]);

    // Live updates
    useEffect(() => {
        if (!ready) return;
        let source: EventSource | null = null;
        let timer: number | undefined;
        let dropped = false;
        const refreshTimers = new Map<string, number>();

        const update = (fn: (state: PiState) => PiState) =>
            setStatus((prev) => (prev.type === 'ready' ? { type: 'ready', state: fn(prev.state) } : prev));

        // A pin change on a device pin (all outputs off, the workbench) sends only
        // a pin event. Read the device again, once for each burst of events.
        const refreshDevicesOn = (pin: number) => {
            for (const device of devices.current) {
                if (!device.pins.includes(pin)) continue;
                const name = device.name;
                window.clearTimeout(refreshTimers.get(name));
                refreshTimers.set(
                    name,
                    window.setTimeout(() => {
                        refreshTimers.delete(name);
                        api.get<{ device: Device }>(`/devices/${encodeURIComponent(name)}`)
                            .then(({ device: fresh }) =>
                                update((s) => ({
                                    ...s,
                                    devices: s.devices.map((d) => (d.name === name ? fresh : d)),
                                })),
                            )
                            .catch(() => {
                                // The next event or reload shows the device again.
                            });
                    }, DEVICE_REFRESH_MS),
                );
            }
        };

        const open = () => {
            source = new EventSource(`${config.api}/stream`, { withCredentials: true });
            source.onopen = () => {
                setConnected(true);
                // Catch up on what happened while the stream was down.
                if (dropped) void load();
                dropped = false;
            };
            source.onerror = () => {
                setConnected(false);
                dropped = true;
                if (source?.readyState === EventSource.CLOSED) {
                    // The browser gave up, for example on a 401. Check the lock, then try again.
                    source.close();
                    timer = window.setTimeout(() => {
                        void load().then(open);
                    }, 3000);
                }
            };
            source.addEventListener('gpio', (msg) => {
                try {
                    const data = JSON.parse((msg as MessageEvent<string>).data) as {
                        event?: GpioEvent;
                        pins?: PinSnapshot[];
                        telemetry?: Telemetry;
                    };
                    update((s) => ({
                        ...s,
                        pins: data.pins ?? s.pins,
                        telemetry: data.telemetry ?? s.telemetry,
                        devices: data.event ? applyDeviceEvent(s.devices, data.event) : s.devices,
                        events: data.event ? [data.event, ...s.events].slice(0, MAX_EVENTS) : s.events,
                    }));
                    if (data.event && data.event.kind !== 'device' && data.event.pin !== null) {
                        refreshDevicesOn(data.event.pin);
                    }
                } catch {
                    // Ignore a malformed frame.
                }
            });
            source.addEventListener('telemetry', (msg) => {
                try {
                    const telemetry = JSON.parse((msg as MessageEvent<string>).data) as Telemetry;
                    update((s) => ({ ...s, telemetry }));
                } catch {
                    // Ignore a malformed frame.
                }
            });
        };

        open();
        return () => {
            window.clearTimeout(timer);
            refreshTimers.forEach((id) => window.clearTimeout(id));
            source?.close();
            setConnected(false);
        };
    }, [ready, load]);

    const setTelemetry = useCallback((telemetry: Telemetry) => {
        setStatus((prev) => (prev.type === 'ready' ? { type: 'ready', state: { ...prev.state, telemetry } } : prev));
    }, []);

    /** Show the state that an action returned, before its event comes. */
    const setDeviceState = useCallback((name: string, state: unknown) => {
        setStatus((prev) =>
            prev.type === 'ready'
                ? { type: 'ready', state: { ...prev.state, devices: withDeviceState(prev.state.devices, name, state) } }
                : prev,
        );
    }, []);

    return { status, connected, retry, setTelemetry, setDeviceState };
}

function withDeviceState(devices: Device[], name: string, state: unknown): Device[] {
    if (!state || typeof state !== 'object') return devices;
    return devices.map((d) =>
        d.name === name ? { ...d, state: state as Record<string, unknown>, error: null } : d,
    );
}

/** A `device` event carries the new state of the device. */
function applyDeviceEvent(devices: Device[], event: GpioEvent): Device[] {
    if (event.kind !== 'device' || !event.name) return devices;
    return withDeviceState(devices, event.name, event.state);
}

/* Part state */

export const KIND_LABEL: Record<PartKind, string> = {
    led: 'LED',
    button: 'Button',
    buzzer: 'Buzzer',
    relay: 'Relay',
    input: 'Input',
    output: 'Output',
};

/** True when the part is on: LED lit, relay engaged, button pressed, buzzer sounding. */
export function partActive(part: Part, pin: PinSnapshot | undefined): boolean {
    if (!pin) return false;
    switch (part.kind) {
        case 'buzzer':
            return pin.pwm !== null || (pin.level === 'high') !== part.active_low;
        case 'button':
        case 'input': {
            // A pull-up input reads low when pressed.
            const activeLow = pin.pull === 'up' ? true : pin.pull === 'down' ? false : part.active_low;
            return (pin.level === 'low') === activeLow;
        }
        default:
            return pin.mode !== 'input' && (pin.level === 'high') !== part.active_low;
    }
}

export function partStateLabel(part: Part, active: boolean, pin?: PinSnapshot): string {
    switch (part.kind) {
        case 'led':
        case 'output':
            return active ? 'On' : 'Off';
        case 'relay':
            return active ? 'Engaged' : 'Released';
        case 'button':
            return active ? 'Pressed' : 'Released';
        case 'input':
            return active ? 'Active' : 'Idle';
        case 'buzzer':
            return pin?.pwm ? `Sounding at ${Math.round(pin.pwm.frequency_hz)} Hz` : active ? 'Sounding' : 'Quiet';
    }
}

/** The main action of a part, or null if it has none. */
export function partAction(part: Part, active: boolean): { label: string; run: () => Promise<unknown> } | null {
    switch (part.kind) {
        case 'led':
        case 'output':
            return { label: active ? 'Turn off' : 'Turn on', run: () => api.post(`/pins/${part.pin}/toggle`) };
        case 'relay':
            return { label: active ? 'Release' : 'Engage', run: () => api.post(`/pins/${part.pin}/toggle`) };
        case 'button':
            return { label: 'Press', run: () => api.post(`/pins/${part.pin}/press`) };
        case 'buzzer':
            return { label: 'Play chime', run: () => api.post('/buzzer', { pin: part.pin, mode: 'chime' }) };
        case 'input':
            return null;
    }
}

/** Extra actions for the detail panel and the cards. */
export function partExtras(part: Part): { label: string; run: () => Promise<unknown> }[] {
    switch (part.kind) {
        case 'led':
        case 'output':
            return [{ label: 'Pulse 400 ms', run: () => api.post(`/pins/${part.pin}/pulse`, { duration_ms: 400 }) }];
        case 'relay':
            return [{ label: 'Engage for 10 s', run: () => api.post(`/relays/${part.pin}/timer`, { seconds: 10 }) }];
        case 'buzzer':
            return [
                {
                    label: 'Beep at 880 Hz',
                    run: () =>
                        api.post('/buzzer', { pin: part.pin, mode: 'beep', frequency_hz: 880, duration_ms: 180 }),
                },
            ];
        default:
            return [];
    }
}

export function partCode(part: Part): string {
    return `pins.${part.kind}(${JSON.stringify(part.name)}, ${part.pin});`;
}

/* Formatting */

export function formatUptime(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
}

export function formatTime(ms: number): string {
    return new Date(ms).toLocaleTimeString([], {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    });
}

/** `true` while `active`, and for `holdMs` after, so short pulses stay visible. */
export function useHeld(active: boolean, holdMs = 450): boolean {
    const [held, setHeld] = useState(active);
    useEffect(() => {
        if (active) {
            setHeld(true);
            return;
        }
        const timer = window.setTimeout(() => setHeld(false), holdMs);
        return () => window.clearTimeout(timer);
    }, [active, holdMs]);
    return active || held;
}
