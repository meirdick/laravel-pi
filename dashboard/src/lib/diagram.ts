/**
 * Wiring diagrams in Wokwi's diagram.json format: parse one, find where each
 * pin is, trace which GPIO pin each part is on, and check the wiring.
 *
 * The Pi is a `board-raspberry-pi` part. Its pins are named `GPIO17`,
 * `GND.1`, `3V3.1`, `5V.1`, or by physical number (`11`). Breadboard holes
 * use Wokwi's names: `10t.a` (column 10, top half, row a) and `tp.3` (third
 * hole of the top + rail).
 *
 * No DOM and no React: the dashboard and the site's build both import this.
 */
import {
    BREADBOARDS,
    PI_HEADER,
    type PinDef,
    breadboardHole,
    formatOhms,
    ohms,
    partDef,
    piPhysical,
} from './diagram-parts.ts';

export interface DiagramPart {
    id: string;
    type: string;
    left: number;
    top: number;
    rotate: number;
    hide?: boolean;
    attrs: Record<string, unknown>;
}

/** `[from, to, color, route]`, such as `["led1:A", "pi:GPIO17", "orange", ["v-20"]]`. */
export type Connection = [string, string, string, string[]];

export interface Diagram {
    version: 1;
    author?: string;
    editor?: string;
    parts: DiagramPart[];
    connections: Connection[];
}

export type ParseResult = { ok: true; diagram: Diagram } | { ok: false; error: string };

const num = (value: unknown, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

/** Read a diagram.json, as text or parsed JSON. Errors are for people. */
export function parseDiagram(input: unknown): ParseResult {
    let data = input;
    if (typeof input === 'string') {
        try {
            data = JSON.parse(input);
        } catch {
            return { ok: false, error: 'This file is not JSON. Use a diagram.json from Wokwi or the wiring editor.' };
        }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { ok: false, error: 'A diagram is a JSON object with "parts" and "connections".' };
    }
    const raw = data as Record<string, unknown>;
    if (!Array.isArray(raw.parts)) return { ok: false, error: 'The diagram has no "parts" list.' };

    const parts: DiagramPart[] = [];
    const ids = new Set<string>();
    for (const [i, value] of raw.parts.entries()) {
        const p = (value ?? {}) as Record<string, unknown>;
        if (typeof p.id !== 'string' || p.id === '' || typeof p.type !== 'string' || p.type === '') {
            return { ok: false, error: `Part ${i + 1} needs an "id" and a "type".` };
        }
        if (ids.has(p.id)) return { ok: false, error: `Two parts have the id "${p.id}". Each id must be unique.` };
        ids.add(p.id);
        parts.push({
            id: p.id,
            type: p.type,
            left: num(p.left),
            top: num(p.top),
            rotate: num(p.rotate),
            ...(p.hide === true ? { hide: true } : {}),
            attrs: p.attrs && typeof p.attrs === 'object' && !Array.isArray(p.attrs) ? (p.attrs as Record<string, unknown>) : {},
        });
    }

    const connections: Connection[] = [];
    for (const [i, value] of (Array.isArray(raw.connections) ? raw.connections : []).entries()) {
        if (!Array.isArray(value) || typeof value[0] !== 'string' || typeof value[1] !== 'string') {
            return { ok: false, error: `Connection ${i + 1} needs two pins, such as ["led1:A", "pi:GPIO17"].` };
        }
        const route = Array.isArray(value[3]) ? value[3].filter((s): s is string => typeof s === 'string') : [];
        connections.push([value[0], value[1], typeof value[2] === 'string' ? value[2] : '', route]);
    }

    return {
        ok: true,
        diagram: {
            version: 1,
            ...(typeof raw.author === 'string' ? { author: raw.author } : {}),
            ...(typeof raw.editor === 'string' ? { editor: raw.editor } : {}),
            parts,
            connections,
        },
    };
}

/** The JSON to save: Wokwi's field order, one connection per line. */
export function stringifyDiagram(diagram: Diagram): string {
    const part = (p: DiagramPart) =>
        JSON.stringify({
            type: p.type,
            id: p.id,
            top: Math.round(p.top * 100) / 100,
            left: Math.round(p.left * 100) / 100,
            ...(p.rotate ? { rotate: p.rotate } : {}),
            ...(p.hide ? { hide: true } : {}),
            attrs: p.attrs,
        });
    const lines = [
        '{',
        '  "version": 1,',
        `  "author": ${JSON.stringify(diagram.author ?? '')},`,
        `  "editor": ${JSON.stringify(diagram.editor ?? 'laravel-pi')},`,
        '  "parts": [',
        diagram.parts.map((p) => `    ${part(p)}`).join(',\n'),
        '  ],',
        '  "connections": [',
        diagram.connections.map((c) => `    ${JSON.stringify(c)}`).join(',\n'),
        '  ]',
        '}',
    ];
    return `${lines.join('\n').replace('[\n\n  ]', '[]')}\n`;
}

/** True when two diagrams have the same parts and wires. The author and editor do not count. */
export function sameDiagram(a: Diagram, b: Diagram): boolean {
    const key = (d: Diagram) => stringifyDiagram({ ...d, author: '', editor: '' });
    return key(a) === key(b);
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export interface Point {
    x: number;
    y: number;
}

export interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
}

export function splitRef(ref: string): [string, string] {
    const i = ref.indexOf(':');
    return i < 0 ? [ref, ''] : [ref.slice(0, i), ref.slice(i + 1)];
}

/** Rotate around the center of the part, as Wokwi does. */
function place(part: DiagramPart, x: number, y: number): Point {
    const { w, h } = partDef(part.type).size(part.attrs);
    if (!part.rotate) return { x: part.left + x, y: part.top + y };
    const a = (part.rotate * Math.PI) / 180;
    const cx = w / 2;
    const cy = h / 2;
    const dx = x - cx;
    const dy = y - cy;
    return {
        x: part.left + cx + dx * Math.cos(a) - dy * Math.sin(a),
        y: part.top + cy + dx * Math.sin(a) + dy * Math.cos(a),
    };
}

/** A pin of a part, by name, in part coordinates. */
export function findPin(part: DiagramPart, name: string): PinDef | null {
    if (part.type in BREADBOARDS) {
        const hole = breadboardHole(part.type, name);
        return hole ? { name, x: hole.x, y: hole.y } : null;
    }
    const pins = partDef(part.type).pins(part.attrs);
    if (part.type === 'board-raspberry-pi') {
        const physical = piPhysical(name);
        const canonical = physical ? PI_HEADER[physical - 1].name : null;
        return pins.find((p) => p.name === canonical) ?? null;
    }
    return pins.find((p) => p.name === name) ?? null;
}

/** Where a pin is on the diagram. Unknown parts give their center; unknown pins give `null`. */
export function pinPoint(diagram: Diagram, ref: string): Point | null {
    const [id, name] = splitRef(ref);
    const part = diagram.parts.find((p) => p.id === id);
    if (!part) return null;
    const def = partDef(part.type);
    if (def.title === 'Unknown part') {
        const { w, h } = def.size(part.attrs);
        return place(part, w / 2, h / 2);
    }
    const pin = findPin(part, name);
    return pin ? place(part, pin.x, pin.y) : null;
}

/** Every pin of a part, on the diagram. */
export function partPins(part: DiagramPart): (PinDef & { at: Point })[] {
    return partDef(part.type)
        .pins(part.attrs)
        .map((pin) => ({ ...pin, at: place(part, pin.x, pin.y) }));
}

/** The box a part covers on the diagram, after rotation. */
export function partBox(part: DiagramPart): Box {
    const { w, h } = partDef(part.type).size(part.attrs);
    const corners = [place(part, 0, 0), place(part, w, 0), place(part, 0, h), place(part, w, h)];
    const pins = partPins(part).map((p) => p.at);
    const all = part.type in BREADBOARDS ? corners : [...corners, ...pins];
    const xs = all.map((p) => p.x);
    const ys = all.map((p) => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

/**
 * The corners of a wire, with Wokwi's placement rules: moves before `*` start
 * at the first pin, moves after `*` end at the second pin, and straight lines
 * join the two ends.
 */
export function wirePoints(from: Point, to: Point, route: string[]): Point[] {
    const star = route.indexOf('*');
    const head = star < 0 ? route : route.slice(0, star);
    const tail = star < 0 ? [] : route.slice(star + 1);
    const move = (p: Point, step: string): Point | null => {
        const m = /^([hv])(-?[\d.]+)$/.exec(step.trim());
        if (!m) return null;
        const n = Number(m[2]);
        return m[1] === 'h' ? { x: p.x + n, y: p.y } : { x: p.x, y: p.y + n };
    };

    const start: Point[] = [from];
    let lastV = false;
    for (const step of head) {
        const next = move(start[start.length - 1], step);
        if (next) {
            start.push(next);
            lastV = step.trim().startsWith('v');
        }
    }
    const end: Point[] = [to];
    for (const step of [...tail].reverse()) {
        const next = move(end[end.length - 1], step);
        if (next) end.push(next);
    }
    end.reverse();

    const a = start[start.length - 1];
    const b = end[0];
    const joint = lastV ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
    const points = [...start, joint, ...end];
    return points.filter((p, i) => i === 0 || Math.abs(p.x - points[i - 1].x) > 0.01 || Math.abs(p.y - points[i - 1].y) > 0.01);
}

/** An SVG path through the points, with rounded corners. */
export function roundedPath(points: Point[], radius = 5): string {
    const f = (n: number) => Math.round(n * 100) / 100;
    if (points.length < 2) return '';
    let d = `M ${f(points[0].x)} ${f(points[0].y)}`;
    for (let i = 1; i < points.length - 1; i++) {
        const p = points[i];
        const prev = points[i - 1];
        const next = points[i + 1];
        const lin = Math.hypot(p.x - prev.x, p.y - prev.y);
        const lout = Math.hypot(next.x - p.x, next.y - p.y);
        const r = Math.min(radius, lin / 2, lout / 2);
        const a = { x: p.x - ((p.x - prev.x) / lin) * r, y: p.y - ((p.y - prev.y) / lin) * r };
        const b = { x: p.x + ((next.x - p.x) / lout) * r, y: p.y + ((next.y - p.y) / lout) * r };
        d += ` L ${f(a.x)} ${f(a.y)} Q ${f(p.x)} ${f(p.y)} ${f(b.x)} ${f(b.y)}`;
    }
    const last = points[points.length - 1];
    return `${d} L ${f(last.x)} ${f(last.y)}`;
}

// ---------------------------------------------------------------------------
// Nets: which pins are joined, by wires, by breadboard strips, and by a part
// pin pushed into a breadboard hole.
// ---------------------------------------------------------------------------

/** How close a pin must be to a hole to sit in it. Wokwi's LED legs are 10 px apart, the holes 9.6. */
const PLUG_TOLERANCE = 3.5;

export interface Nets {
    /** The net of a pin, such as `led1:A`. Pins on nothing get their own net. */
    of: (ref: string) => string;
    /** The breadboard hole each part pin sits in, such as `bb1:10t.c`. */
    plugged: Map<string, string>;
}

export function canonicalRef(diagram: Diagram, ref: string): string {
    const [id, name] = splitRef(ref);
    const part = diagram.parts.find((p) => p.id === id);
    if (!part) return ref;
    if (part.type === 'board-raspberry-pi') {
        const physical = piPhysical(name);
        if (!physical) return ref;
        const pin = PI_HEADER[physical - 1];
        // Every ground pin is one net, and so is each power rail.
        if (pin.kind === 'ground') return `${id}:GND`;
        if (pin.kind === '3v3') return `${id}:3V3`;
        if (pin.kind === '5v') return `${id}:5V`;
        return `${id}:${pin.name}`;
    }
    if (part.type in BREADBOARDS) {
        const hole = breadboardHole(part.type, name);
        return hole ? `${id}:strip:${hole.strip}` : ref;
    }
    return ref;
}

export function buildNets(diagram: Diagram): Nets {
    const parent = new Map<string, string>();
    const find = (a: string): string => {
        let root = a;
        while (parent.has(root) && parent.get(root) !== root) root = parent.get(root)!;
        parent.set(a, root);
        return root;
    };
    const union = (a: string, b: string) => {
        const ra = find(canonicalRef(diagram, a));
        const rb = find(canonicalRef(diagram, b));
        if (ra !== rb) parent.set(ra, rb);
    };

    for (const [from, to] of diagram.connections) union(from, to);

    for (const part of diagram.parts) {
        for (const [a, b] of partDef(part.type).bridges ?? []) union(`${part.id}:${a}`, `${part.id}:${b}`);
    }

    const plugged = new Map<string, string>();
    const boards = diagram.parts.filter((p) => p.type in BREADBOARDS);
    if (boards.length > 0) {
        const holes = boards.flatMap((bb) => partPins(bb).map((pin) => ({ ref: `${bb.id}:${pin.name}`, at: pin.at })));
        for (const part of diagram.parts) {
            if (part.type in BREADBOARDS || part.type === 'board-raspberry-pi') continue;
            for (const pin of partPins(part)) {
                const hole = holes.find(
                    (h) => Math.abs(h.at.x - pin.at.x) <= PLUG_TOLERANCE && Math.abs(h.at.y - pin.at.y) <= PLUG_TOLERANCE,
                );
                if (hole) {
                    plugged.set(`${part.id}:${pin.name}`, hole.ref);
                    union(`${part.id}:${pin.name}`, hole.ref);
                }
            }
        }
    }

    return { of: (ref) => find(canonicalRef(diagram, ref)), plugged };
}

// ---------------------------------------------------------------------------
// Wiring check: what each part is, which GPIO pin it is on, and the line
// that declares it in src/hardware.rs.
// ---------------------------------------------------------------------------

export type DerivedKind =
    | 'led'
    | 'dimmer'
    | 'output'
    | 'button'
    | 'buzzer'
    | 'relay'
    | 'input'
    | 'servo'
    | 'display'
    | 'temperature';

export interface DerivedPart {
    id: string;
    /** The name in src/hardware.rs: the id in snake_case. */
    name: string;
    type: string;
    kind: DerivedKind;
    /** The GPIO pin, or null for an I2C part or a part not wired to one. */
    bcm: number | null;
    /** The line for src/hardware.rs, or null when the part is not wired yet. */
    line: string | null;
    /** A comment for that line: how it is wired. */
    comment: string;
}

export interface Problem {
    level: 'error' | 'warning';
    part?: string;
    message: string;
}

export interface Analysis {
    parts: DerivedPart[];
    problems: Problem[];
    /** src/hardware.rs for the diagram. */
    code: string;
}

interface Reach {
    gpio: number[];
    ground: boolean;
    v33: boolean;
    v5: boolean;
    resistors: number[];
}

export function rustName(id: string): string {
    const name = id
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '');
    return /^[a-z]/.test(name) ? name : `part_${name}`;
}

const physicalOf = (bcm: number) => PI_HEADER.find((p) => p.bcm === bcm)?.physical ?? 0;

export function analyzeDiagram(diagram: Diagram): Analysis {
    const nets = buildNets(diagram);
    const pi = diagram.parts.find((p) => p.type === 'board-raspberry-pi');
    const problems: Problem[] = [];
    const parts: DerivedPart[] = [];

    for (const [from, to] of diagram.connections) {
        for (const ref of [from, to]) {
            const [id, name] = splitRef(ref);
            const part = diagram.parts.find((p) => p.id === id);
            if (!part) problems.push({ level: 'warning', message: `A wire goes to ${ref}, but there is no part "${id}".` });
            else if (partDef(part.type).title !== 'Unknown part' && !findPin(part, name)) {
                problems.push({ level: 'warning', part: id, message: `A wire goes to ${ref}, but ${id} has no pin "${name}".` });
            }
        }
    }

    // What is on each net: Pi pins, and resistor legs.
    const piNets = new Map<string, { gpio: number[]; ground: boolean; v33: boolean; v5: boolean }>();
    const resistorLegs = new Map<string, { id: string; other: string }[]>();
    const netInfo = (net: string) => {
        let info = piNets.get(net);
        if (!info) {
            info = { gpio: [], ground: false, v33: false, v5: false };
            piNets.set(net, info);
        }
        return info;
    };
    if (pi) {
        for (const pin of PI_HEADER) {
            const info = netInfo(nets.of(`${pi.id}:${pin.name}`));
            if (pin.kind === 'gpio' && !info.gpio.includes(pin.bcm!)) info.gpio.push(pin.bcm!);
            if (pin.kind === 'ground') info.ground = true;
            if (pin.kind === '3v3') info.v33 = true;
            if (pin.kind === '5v') info.v5 = true;
        }
    }
    for (const part of diagram.parts.filter((p) => p.type === 'wokwi-resistor')) {
        for (const [leg, other] of [
            ['1', '2'],
            ['2', '1'],
        ]) {
            const net = nets.of(`${part.id}:${leg}`);
            const list = resistorLegs.get(net) ?? [];
            list.push({ id: part.id, other: nets.of(`${part.id}:${other}`) });
            resistorLegs.set(net, list);
        }
    }

    // Shorts on the Pi's own pins.
    for (const info of piNets.values()) {
        const supplies = [info.ground && 'GND', info.v33 && '3.3 V', info.v5 && '5 V'].filter(Boolean);
        if (supplies.length > 1) {
            problems.push({ level: 'error', message: `${supplies.join(' and ')} are wired together. That is a short circuit.` });
        }
        for (const bcm of info.gpio) {
            if (info.v5) problems.push({ level: 'error', message: `GPIO ${bcm} is wired to 5 V. That can destroy the pin. Pi GPIO is 3.3 V.` });
            else if (info.ground || info.v33) {
                problems.push({
                    level: 'error',
                    message: `GPIO ${bcm} is wired straight to ${info.ground ? 'GND' : '3.3 V'}. Driving it would short the pin.`,
                });
            }
        }
        if (info.gpio.length > 1) {
            problems.push({ level: 'warning', message: `GPIO ${info.gpio.join(' and GPIO ')} are wired together.` });
        }
    }

    /** What a pin reaches, through wires, strips, and resistors. */
    const reach = (ref: string): Reach => {
        const result: Reach = { gpio: [], ground: false, v33: false, v5: false, resistors: [] };
        const seen = new Set<string>();
        const queue = [nets.of(ref)];
        while (queue.length > 0) {
            const net = queue.shift()!;
            if (seen.has(net)) continue;
            seen.add(net);
            const info = piNets.get(net);
            if (info) {
                result.gpio.push(...info.gpio.filter((g) => !result.gpio.includes(g)));
                result.ground ||= info.ground;
                result.v33 ||= info.v33;
                result.v5 ||= info.v5;
            }
            for (const leg of resistorLegs.get(net) ?? []) {
                if (!result.resistors.includes(ohms(diagram.parts.find((p) => p.id === leg.id)?.attrs.value))) {
                    result.resistors.push(ohms(diagram.parts.find((p) => p.id === leg.id)?.attrs.value));
                }
                queue.push(leg.other);
            }
        }
        return result;
    };

    const gpioOf = (part: DiagramPart, pin: string, label: string): number | null => {
        const r = reach(`${part.id}:${pin}`);
        if (r.gpio.length === 0) {
            problems.push({ level: 'warning', part: part.id, message: `${part.id}: ${label} is not wired to a GPIO pin yet.` });
            return null;
        }
        return r.gpio[0];
    };
    const expect = (part: DiagramPart, pin: string, label: string, to: 'ground' | 'v33' | 'v5' | 'power') => {
        const r = reach(`${part.id}:${pin}`);
        const ok = to === 'power' ? r.v33 || r.v5 : r[to];
        if (!ok) {
            const where = { ground: 'GND', v33: '3.3 V', v5: '5 V', power: '3.3 V or 5 V' }[to];
            problems.push({ level: 'warning', part: part.id, message: `${part.id}: wire ${label} to ${where}.` });
        }
        return r;
    };
    const on = (bcm: number) => `GPIO ${bcm} (pin ${physicalOf(bcm)})`;
    const add = (part: DiagramPart, kind: DerivedKind, bcm: number | null, line: string | null, comment: string) =>
        parts.push({ id: part.id, name: rustName(part.id), type: part.type, kind, bcm, line, comment });

    for (const part of diagram.parts) {
        const name = rustName(part.id);
        const q = JSON.stringify(name);
        switch (part.type) {
            case 'wokwi-led': {
                const kind = (['dimmer', 'output'].includes(String(part.attrs.kind)) ? part.attrs.kind : 'led') as DerivedKind;
                const bcm = gpioOf(part, 'A', 'the long leg (anode)');
                const cathode = expect(part, 'C', 'the short leg (cathode)', 'ground');
                const anode = reach(`${part.id}:A`);
                const resistors = [...anode.resistors, ...cathode.resistors];
                if (bcm !== null && resistors.length === 0) {
                    problems.push({
                        level: 'warning',
                        part: part.id,
                        message: `${part.id}: add a 220 to 330 Ω resistor in series. Without one, the LED draws too much current.`,
                    });
                }
                const r = resistors.length > 0 ? ` + ${formatOhms(resistors[0])} resistor` : '';
                add(part, kind, bcm, bcm === null ? null : `pins.${kind}(${q}, ${bcm});`, bcm === null ? '' : `LED${r}: ${on(bcm)} to GND`);
                break;
            }
            case 'wokwi-pushbutton': {
                const a = reach(`${part.id}:1.l`);
                const b = reach(`${part.id}:2.l`);
                const [signal, other] = a.gpio.length > 0 ? [a, b] : [b, a];
                const bcm = signal.gpio[0] ?? null;
                if (bcm === null) {
                    problems.push({ level: 'warning', part: part.id, message: `${part.id}: wire one side of the button to a GPIO pin.` });
                    add(part, 'button', null, null, '');
                    break;
                }
                const high = other.v33 && !other.ground;
                if (!other.ground && !other.v33) {
                    problems.push({ level: 'warning', part: part.id, message: `${part.id}: wire the other side of the button to GND.` });
                }
                add(
                    part,
                    'button',
                    bcm,
                    `pins.button(${q}, ${bcm})${high ? '.active_high()' : ''};`,
                    `Button: ${on(bcm)} to ${high ? '3.3 V' : 'GND'}`,
                );
                break;
            }
            case 'wokwi-buzzer': {
                const a = reach(`${part.id}:2`);
                const b = reach(`${part.id}:1`);
                const bcm = a.gpio[0] ?? b.gpio[0] ?? null;
                if (bcm === null) problems.push({ level: 'warning', part: part.id, message: `${part.id}: wire the buzzer's + leg to a GPIO pin.` });
                else if (!(a.gpio.length > 0 ? b : a).ground) {
                    problems.push({ level: 'warning', part: part.id, message: `${part.id}: wire the buzzer's other leg to GND.` });
                }
                add(part, 'buzzer', bcm, bcm === null ? null : `pins.buzzer(${q}, ${bcm});`, bcm === null ? '' : `Passive buzzer: ${on(bcm)} to GND`);
                break;
            }
            case 'wokwi-relay-module': {
                const bcm = gpioOf(part, 'IN', 'IN');
                expect(part, 'VCC', 'VCC', 'v5');
                expect(part, 'GND', 'GND', 'ground');
                const high = part.attrs.activeLow === false;
                add(part, 'relay', bcm, bcm === null ? null : `pins.relay(${q}, ${bcm})${high ? '' : '.active_low()'};`, bcm === null ? '' : `Relay module IN: ${on(bcm)}`);
                break;
            }
            case 'wokwi-pir-motion-sensor': {
                const bcm = gpioOf(part, 'OUT', 'OUT');
                expect(part, 'VCC', 'VCC', 'power');
                expect(part, 'GND', 'GND', 'ground');
                add(part, 'input', bcm, bcm === null ? null : `pins.input(${q}, ${bcm});`, bcm === null ? '' : `PIR sensor OUT: ${on(bcm)}`);
                break;
            }
            case 'wokwi-photoresistor-sensor': {
                const bcm = gpioOf(part, 'DO', 'DO');
                const vcc = expect(part, 'VCC', 'VCC', 'v33');
                if (vcc.v5) {
                    problems.push({ level: 'error', part: part.id, message: `${part.id}: VCC on 5 V puts 5 V on DO. Power the module from 3.3 V.` });
                }
                expect(part, 'GND', 'GND', 'ground');
                add(part, 'input', bcm, bcm === null ? null : `pins.input(${q}, ${bcm});`, bcm === null ? '' : `Light sensor DO: ${on(bcm)}`);
                break;
            }
            case 'wokwi-servo': {
                const bcm = gpioOf(part, 'PWM', 'PWM (orange)');
                expect(part, 'V+', 'V+ (red)', 'v5');
                expect(part, 'GND', 'GND (brown)', 'ground');
                add(part, 'servo', bcm, bcm === null ? null : `pins.servo(${q}, ${bcm});`, bcm === null ? '' : `Servo signal: ${on(bcm)}, power from 5 V`);
                break;
            }
            case 'board-ssd1306':
            case 'board-bme280': {
                const sda = reach(`${part.id}:SDA`);
                const scl = reach(`${part.id}:SCL`);
                if (!sda.gpio.includes(2)) problems.push({ level: 'warning', part: part.id, message: `${part.id}: wire SDA to GPIO 2 (pin 3).` });
                if (!scl.gpio.includes(3)) problems.push({ level: 'warning', part: part.id, message: `${part.id}: wire SCL to GPIO 3 (pin 5).` });
                const vcc = expect(part, 'VCC', 'VCC', 'v33');
                if (vcc.v5 && part.type === 'board-bme280') {
                    problems.push({ level: 'warning', part: part.id, message: `${part.id}: power the BME280 from 3.3 V.` });
                }
                expect(part, 'GND', 'GND', 'ground');
                const display = part.type === 'board-ssd1306';
                const address = String(part.attrs.address ?? (display ? '0x3c' : '0x76'));
                add(
                    part,
                    display ? 'display' : 'temperature',
                    null,
                    display ? `pins.display(${q}, ${address});` : `pins.temperature(${q}, Sensor::Bme280 { address: ${address} });`,
                    `${display ? 'SSD1306 display' : 'BME280'} on I2C ${address}: SDA pin 3, SCL pin 5`,
                );
                break;
            }
            case 'board-ds18b20': {
                const dq = reach(`${part.id}:DQ`);
                if (!dq.gpio.includes(4)) problems.push({ level: 'warning', part: part.id, message: `${part.id}: wire DQ to GPIO 4 (pin 7). 1-Wire uses GPIO 4.` });
                if (!dq.v33) {
                    problems.push({ level: 'warning', part: part.id, message: `${part.id}: add a 4.7 kΩ resistor from DQ to 3.3 V.` });
                }
                expect(part, 'VCC', 'VCC', 'v33');
                expect(part, 'GND', 'GND', 'ground');
                const sensor = typeof part.attrs.sensorId === 'string' ? part.attrs.sensorId : '28-00000abc';
                add(part, 'temperature', 4, `pins.temperature(${q}, Sensor::Ds18b20 { id: ${JSON.stringify(sensor)}.into() });`, 'DS18B20 on 1-Wire: DQ to GPIO 4 (pin 7), 4.7 kΩ to 3.3 V');
                break;
            }
        }
    }

    const used = new Map<number, string>();
    for (const part of parts) {
        if (part.bcm === null || part.kind === 'temperature') continue;
        const other = used.get(part.bcm);
        if (other) problems.push({ level: 'error', part: part.id, message: `${other} and ${part.id} are both on GPIO ${part.bcm}.` });
        used.set(part.bcm, part.id);
    }
    if (!pi && parts.length > 0) problems.unshift({ level: 'warning', message: 'Add a Raspberry Pi (board-raspberry-pi) to wire the parts to.' });

    return { parts, problems, code: hardwareCode(parts) };
}

/** src/hardware.rs for the parts. */
export function hardwareCode(parts: DerivedPart[]): string {
    const lines = parts.filter((p) => p.line);
    const sensor = lines.some((p) => p.line!.includes('Sensor::'));
    const body = lines.length
        ? lines.map((p) => `    // ${p.comment}\n    ${p.line}`).join('\n')
        : '    // Wire a part to a GPIO pin to see its line here.';
    return `use laravel_rust_gpio::{${sensor ? 'Sensor, ' : ''}Wiring};\n\npub fn wiring(pins: &mut Wiring) {\n${body}\n}\n`.replace(
        '{Wiring}',
        'Wiring',
    );
}

// ---------------------------------------------------------------------------
// Compare with the app's wiring (src/hardware.rs, from /api/pi/state).
// ---------------------------------------------------------------------------

export interface AppPart {
    name: string;
    kind: string;
    /** GPIO pins. Empty for a bus part. */
    pins: number[];
}

export interface Match {
    name: string;
    status: 'same' | 'different' | 'only-diagram' | 'only-code';
    message: string;
}

const SAME_KIND: Record<string, string[]> = {
    led: ['led'],
    dimmer: ['dimmer'],
    output: ['output'],
    button: ['button'],
    buzzer: ['buzzer'],
    relay: ['relay'],
    input: ['input'],
    servo: ['servo'],
    display: ['display'],
    temperature: ['temperature'],
};

export function compareWiring(derived: DerivedPart[], app: AppPart[]): Match[] {
    const out: Match[] = [];
    const byName = new Map(app.map((p) => [p.name, p]));
    const byPin = new Map(app.flatMap((p) => p.pins.map((pin) => [pin, p] as const)));
    const matched = new Set<string>();
    for (const part of derived) {
        const mine = byName.get(part.name) ?? (part.bcm !== null ? byPin.get(part.bcm) : undefined);
        if (!mine) {
            out.push({
                name: part.name,
                status: 'only-diagram',
                message: part.line ? `Not in src/hardware.rs. Add: ${part.line}` : 'Not in src/hardware.rs, and not wired yet.',
            });
            continue;
        }
        matched.add(mine.name);
        const kindOk = (SAME_KIND[part.kind] ?? [part.kind]).includes(mine.kind);
        const pinOk = part.bcm === null || mine.pins.length === 0 || mine.pins.includes(part.bcm);
        if (kindOk && pinOk) {
            out.push({
                name: mine.name,
                status: 'same',
                message: part.bcm !== null ? `${mine.kind} on GPIO ${part.bcm}` : `${mine.kind}`,
            });
        } else {
            const said = `${mine.kind}${mine.pins.length ? ` on GPIO ${mine.pins.join(', ')}` : ''}`;
            const drawn = `${part.kind}${part.bcm !== null ? ` on GPIO ${part.bcm}` : ''}`;
            out.push({ name: mine.name, status: 'different', message: `The code says ${said}. The diagram has ${drawn}.` });
        }
    }
    for (const part of app) {
        if (!matched.has(part.name)) {
            out.push({ name: part.name, status: 'only-code', message: 'In src/hardware.rs, not in the diagram.' });
        }
    }
    return out;
}
