import { useMemo } from 'react';
import type { BoardInfo } from '../lib/board';
import {
    type HeaderPin,
    type Part,
    type PinSnapshot,
    type Telemetry,
    KIND_LABEL,
    partActive,
    partStateLabel,
    useHeld,
} from '../lib/gpio';
import PiBoard, { COLOR, Hotspot, boardExtent, headerPos, HEADER_X0, PITCH } from './PiBoard';

/**
 * The Pi drawing (`PiBoard`) wired to the parts in `wiring`.
 *
 * A breadboard sits above the Pi, centered over the header. The parts stand on
 * it side by side. Relays are a separate relay module to the right of the
 * breadboard. Each jumper goes down from its part to a lane of its own, along
 * the lane, then down to its header pin. The breadboard gets wider for more
 * parts.
 */

export type Selection = { type: 'act' } | { type: 'pin'; physical: number } | { type: 'part'; name: string };

interface Props {
    board: BoardInfo;
    pins: PinSnapshot[];
    header: HeaderPin[];
    telemetry: Telemetry;
    wiring: Part[];
    selection: Selection;
    onSelect: (selection: Selection) => void;
    onActivatePart: (part: Part) => void;
    onToggleAct: () => void;
}

const PART = {
    breadboard: '#ebe6da',
    strip: '#d9d1bf',
    hole: '#8f897c',
    leg: '#9aa0a6',
    relayPcb: '#1f4fa8',
    sensorPcb: '#1d6a3a',
};

const WIRE_COLORS = ['#f08a24', '#f2cf2b', '#3b8fe0', '#3fbf6a', '#a970f0', '#e05ab5', '#4fd1c5', '#ff6b6b'];
const WIRE_GROUND = '#26272b';
const WIRE_POWER = '#e0393b';

// Layout, in scene units (10 per mm). Breadboard rows are offsets from its top edge.
const SLOT = 104; // Width of one part on the breadboard.
const BB_PAD = 34;
const BB_MIN_W = 300;
const BB_H = 228;
const HOLE = 13;
const ROW = {
    topPlus: 14,
    topMinus: 28,
    upper: 48, // First of 5 rows above the center channel.
    channel: 108,
    lower: 124, // First of 5 rows below the center channel.
    leg: 150, // Part legs end here.
    jumper: 176, // Jumpers start here, in the same column as the leg.
    plus: 196,
    minus: 210,
};
const GLYPH_Y = 84; // Center of a part glyph.
const LABEL_H = 48; // Part names above the breadboard.

// Relay module: one channel per relay part.
const CH_W = 112;
const MOD_GAP = 26;
const MOD_TOP = 18; // Below the breadboard top edge.
const MOD_H = 206;

// Jumper lanes between the breadboard and the header.
const LANE_GAP = 10;
const LANE_LAST = 292; // Lowest lane, just above the board edge.
const LANE_FIRST = 16; // Below the breadboard bottom edge.

const HEADER_CENTER = HEADER_X0 + 9.5 * PITCH;

interface HeaderWire {
    key: string;
    physical: number;
    to: { x: number; y: number };
    color: string;
    live: boolean;
}

/** Positions of the breadboard, the relay module, and each part. */
export function sceneLayout(wiring: Part[], laneCount: number, extent: { right: number; bottom: number }) {
    const onBoard = wiring.filter((p) => p.kind !== 'relay');
    const relays = wiring.filter((p) => p.kind === 'relay');
    const bbW = Math.max(BB_MIN_W, onBoard.length * SLOT + BB_PAD * 2);
    const bbX = Math.round(HEADER_CENTER - bbW / 2);
    const firstLane = LANE_LAST - (laneCount - 1) * LANE_GAP;
    const bbY = firstLane - LANE_FIRST - BB_H;
    const modW = relays.length * CH_W + 20;
    const modX = bbX + bbW + MOD_GAP;
    const right = relays.length > 0 ? modX + modW : bbX + bbW;
    const left = Math.min(120, bbX - 40);
    const top = bbY - LABEL_H - 30;
    const viewRight = Math.max(extent.right, right + 40);
    return {
        bb: { x: bbX, y: bbY, w: bbW, h: BB_H },
        mod: relays.length > 0 ? { x: modX, y: bbY + MOD_TOP, w: modW, h: MOD_H } : null,
        onBoard,
        relays,
        firstLane,
        /** Center x of each part on the breadboard. */
        slotX: (i: number) => bbX + BB_PAD + SLOT * i + SLOT / 2,
        viewBox: `${left} ${top} ${viewRight - left} ${extent.bottom - top}`,
    };
}

type Layout = ReturnType<typeof sceneLayout>;

/** Path from a header pin up to its lane, along it, then up to the target. */
function route(from: { x: number; y: number }, exitDx: number, lane: number, to: { x: number; y: number }) {
    const x0 = from.x + exitDx;
    const r = 6;
    const dir = to.x >= x0 ? 1 : -1;
    if (Math.abs(to.x - x0) < r * 2) {
        return `M ${from.x} ${from.y} L ${x0} ${from.y - 8} L ${x0} ${lane} L ${to.x} ${lane} L ${to.x} ${to.y}`;
    }
    return [
        `M ${from.x} ${from.y}`,
        `L ${x0} ${from.y - 8}`,
        `L ${x0} ${lane + r}`,
        `Q ${x0} ${lane} ${x0 + dir * r} ${lane}`,
        `L ${to.x - dir * r} ${lane}`,
        `Q ${to.x} ${lane} ${to.x} ${lane - r}`,
        `L ${to.x} ${to.y}`,
    ].join(' ');
}

/** Odd pins (inner row) leave to the left of the pin, even pins to the right. */
const exitDx = (physical: number) => (physical % 2 === 1 ? -4 : 4);

/**
 * Lane order, top lane first, with the fewest wire crossings. Small sets try
 * every order. Large sets try a few sorted orders.
 */
function laneOrder(spans: { pin: number; to: number }[]): number[] {
    const within = (x: number, a: number, b: number) => x > Math.min(a, b) && x < Math.max(a, b);
    const crossings = (order: number[]) => {
        let n = 0;
        for (let a = 0; a < order.length; a++) {
            for (let b = a + 1; b < order.length; b++) {
                const hi = spans[order[a]];
                const lo = spans[order[b]];
                // The upper wire goes down to its pin through the lower lane.
                if (within(hi.pin, lo.pin, lo.to)) n++;
                // The lower wire goes up to its target through the upper lane.
                if (within(lo.to, hi.pin, hi.to)) n++;
            }
        }
        return n;
    };
    const ids = spans.map((_, i) => i);
    const candidates: number[][] = [];
    if (ids.length <= 7) {
        const permute = (rest: number[], done: number[]) => {
            if (rest.length === 0) candidates.push(done);
            rest.forEach((id, i) => permute([...rest.slice(0, i), ...rest.slice(i + 1)], [...done, id]));
        };
        permute(ids, []);
    } else {
        const byTo = [...ids].sort((a, b) => spans[a].to - spans[b].to);
        const byPin = [...ids].sort((a, b) => spans[a].pin - spans[b].pin);
        candidates.push(byTo, [...byTo].reverse(), byPin, [...byPin].reverse());
    }
    let best = candidates[0];
    let bestN = Infinity;
    for (const order of candidates) {
        const n = crossings(order);
        if (n < bestN) {
            best = order;
            bestN = n;
        }
    }
    return best;
}

type Cell = { gx: number; gy: number; legY: number };

/** A jumper wire. It lets clicks through to the header pin under it. */
function Wire({ d, color, live }: { d: string; color: string; live?: boolean }) {
    return (
        <g pointerEvents="none">
            <path
                d={d}
                fill="none"
                stroke="rgba(0,0,0,0.35)"
                strokeWidth={6}
                strokeLinecap="round"
                transform="translate(1.5 2.5)"
            />
            <path d={d} fill="none" stroke={color} strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
            <path
                d={d}
                fill="none"
                stroke="rgba(255,255,255,0.28)"
                strokeWidth={1.4}
                strokeLinecap="round"
                transform="translate(-1 -1)"
            />
            {live && (
                <path d={d} fill="none" className="wire-current" stroke="#fffbe6" strokeWidth={2.2} strokeLinecap="round" />
            )}
        </g>
    );
}

function Socket({ x, y }: { x: number; y: number }) {
    return <rect x={x - 3} y={y - 3} width="6" height="6" rx="1" fill="#2b2b2b" />;
}

function Legs({ cell, from }: { cell: Cell; from: number }) {
    const { gx, legY } = cell;
    return (
        <g stroke={PART.leg} strokeWidth="2" fill="none">
            <line x1={gx - 7} y1={from} x2={gx - 7} y2={legY} />
            <line x1={gx + 7} y1={from} x2={gx + 7} y2={legY} />
        </g>
    );
}

function LedGlyph({ cell, on }: { cell: Cell; on: boolean }) {
    const { gx, gy } = cell;
    return (
        <g>
            <Legs cell={cell} from={gy + 14} />
            {on && <circle cx={gx} cy={gy - 2} r="28" fill="#ff4a2a" filter="url(#glow)" opacity="0.85" />}
            <rect x={gx - 14} y={gy + 6} width="28" height="7" rx="2" fill={on ? '#ff6a50' : '#7d241c'} />
            <path
                d={`M ${gx - 12} ${gy + 8} L ${gx - 12} ${gy - 6} A 12 12 0 0 1 ${gx + 12} ${gy - 6} L ${gx + 12} ${gy + 8} Z`}
                fill={on ? 'url(#led-on)' : 'url(#led-off)'}
            />
        </g>
    );
}

function ButtonGlyph({ cell, pressed }: { cell: Cell; pressed: boolean }) {
    const { gx, gy } = cell;
    return (
        <g>
            <Legs cell={cell} from={gy + 17} />
            {[gx - 10, gx + 10].map((x) =>
                [gy - 14, gy + 14].map((y) => (
                    <rect key={`${x}-${y}`} x={x - 2} y={y - 2} width="4" height="4" fill={PART.leg} />
                )),
            )}
            <rect x={gx - 18} y={gy - 17} width="36" height="34" rx="3" fill="#2b2d31" stroke="#0e0f11" />
            <circle
                cx={gx}
                cy={gy}
                r={pressed ? 9 : 11}
                fill={pressed ? '#16171a' : '#3a3d43'}
                stroke="#0e0f11"
                strokeWidth="2"
            />
            <circle cx={gx} cy={gy} r={pressed ? 5 : 7} fill={pressed ? '#25272b' : '#53575e'} />
        </g>
    );
}

function BuzzerGlyph({ cell, sounding }: { cell: Cell; sounding: boolean }) {
    const { gx, gy } = cell;
    return (
        <g>
            <Legs cell={cell} from={gy + 20} />
            {sounding &&
                [0, 1, 2].map((i) => (
                    <circle
                        key={i}
                        cx={gx}
                        cy={gy}
                        r="24"
                        fill="none"
                        stroke="#f2cf2b"
                        strokeWidth="2"
                        className="buzz-ring"
                        style={{ animationDelay: `${i * 0.33}s` }}
                    />
                ))}
            <circle cx={gx} cy={gy} r="24" fill="#1c1d20" stroke="#000" />
            <circle cx={gx} cy={gy} r="16" fill="none" stroke="#2c2e33" strokeWidth="2" />
            <circle cx={gx} cy={gy} r="4" fill="#0a0a0b" />
            <text x={gx - 15} y={gy - 9} className="fill-white/60 text-[10px] font-bold">
                +
            </text>
        </g>
    );
}

function OutputGlyph({ cell, on }: { cell: Cell; on: boolean }) {
    const { gx, gy } = cell;
    return (
        <g>
            <Legs cell={cell} from={gy + 20} />
            <rect x={gx - 36} y={gy - 20} width="72" height="40" rx="6" fill="#2b2d31" stroke="#0e0f11" />
            {on && <circle cx={gx - 16} cy={gy} r="14" fill="#ffb02a" filter="url(#glow)" opacity="0.9" />}
            <circle cx={gx - 16} cy={gy} r="9" fill={on ? '#ffd27a' : '#4a3a1c'} stroke="#0e0f11" />
            <text x={gx + 12} y={gy + 4} textAnchor="middle" className="fill-white/60 font-mono text-[11px]">
                out
            </text>
        </g>
    );
}

function InputGlyph({ cell, on }: { cell: Cell; on: boolean }) {
    const { gx, gy } = cell;
    return (
        <g>
            <Legs cell={cell} from={gy + 22} />
            <rect x={gx - 36} y={gy - 22} width="72" height="44" rx="4" fill={PART.sensorPcb} stroke="#14512b" />
            <circle cx={gx - 8} cy={gy} r="15" fill="#f1f1ec" stroke="#c9c9c0" />
            <circle cx={gx - 8} cy={gy} r="9" fill="none" stroke="#d6d6cc" />
            {on && <circle cx={gx + 22} cy={gy - 10} r="9" fill="#38bdf8" filter="url(#glow)" opacity="0.9" />}
            <rect x={gx + 17} y={gy - 14} width="10" height="8" rx="2" fill={on ? '#7dd3fc' : '#1e3a4a'} />
            <text x={gx + 22} y={gy + 14} textAnchor="middle" className="fill-white/60 font-mono text-[10px]">
                in
            </text>
        </g>
    );
}

function truncate(text: string, max: number) {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Name and pin of a part, on the mat above it. */
function PartLabel({ x, y, part, width }: { x: number; y: number; part: Part; width: number }) {
    const max = Math.floor(width / 8);
    return (
        <g pointerEvents="none">
            <text x={x} y={y - 22} textAnchor="middle" className="fill-[#e9f0e4] text-[13px] font-semibold">
                {truncate(part.label || part.name, max)}
            </text>
            <text x={x} y={y - 7} textAnchor="middle" className="fill-[#e9f0e4]/60 font-mono text-[10px]">
                GPIO {part.pin} · {KIND_LABEL[part.kind].toLowerCase()}
            </text>
        </g>
    );
}

/** A resistor standing between two holes in one column. */
function Resistor({ x, y1, y2 }: { x: number; y1: number; y2: number }) {
    const mid = (y1 + y2) / 2;
    return (
        <g pointerEvents="none">
            <line x1={x} y1={y1} x2={x} y2={y2} stroke={PART.leg} strokeWidth="2" />
            <rect x={x - 5} y={mid - 11} width="10" height="22" rx="5" fill="#d9c49a" />
            {['#c0392b', '#c0392b', '#6b3e1e', COLOR.gold].map((color, i) => (
                <rect key={i} x={x - 5} y={mid - 8 + i * 4 + (i === 3 ? 3 : 0)} width="10" height="2.5" fill={color} />
            ))}
        </g>
    );
}

function PartNode({
    part,
    pin,
    gx,
    bbY,
    selected,
    onSelect,
    onActivate,
}: {
    part: Part;
    pin: PinSnapshot | undefined;
    gx: number;
    bbY: number;
    selected: boolean;
    onSelect: () => void;
    onActivate: () => void;
}) {
    const rawActive = partActive(part, pin);
    // Hold short pulses, chimes, and presses long enough to see.
    const active = useHeld(rawActive, part.kind === 'buzzer' ? 500 : part.kind === 'button' ? 300 : 0);
    const state = partStateLabel(part, active, pin).toLowerCase();
    const verb = { led: 'Toggle it', output: 'Toggle it', relay: 'Toggle it', button: 'Press it', buzzer: 'Play a chime', input: 'Show details' }[part.kind];
    const cell = { gx, gy: bbY + GLYPH_Y, legY: bbY + ROW.leg };

    let glyph;
    switch (part.kind) {
        case 'led':
            glyph = <LedGlyph cell={cell} on={active} />;
            break;
        case 'button':
            glyph = <ButtonGlyph cell={cell} pressed={active} />;
            break;
        case 'buzzer':
            glyph = <BuzzerGlyph cell={cell} sounding={active} />;
            break;
        case 'input':
            glyph = <InputGlyph cell={cell} on={active} />;
            break;
        default:
            glyph = <OutputGlyph cell={cell} on={active} />;
    }

    return (
        <g>
            {/* The connected column from each leg to its jumper hole */}
            {[gx - 7, gx + 7].map((x) => (
                <g key={x}>
                    <rect
                        x={x - 4}
                        y={bbY + ROW.leg - 4}
                        width="8"
                        height={ROW.jumper - ROW.leg + 8}
                        rx="2"
                        fill={PART.strip}
                    />
                    <Socket x={x} y={bbY + ROW.leg} />
                </g>
            ))}
            <Hotspot
                label={`${part.label}, ${KIND_LABEL[part.kind]} on GPIO ${part.pin}, ${state}. ${verb}.`}
                selected={selected}
                onSelect={onSelect}
                onActivate={part.kind === 'input' ? undefined : onActivate}
            >
                <rect
                    x={gx - SLOT / 2 + 4}
                    y={bbY - LABEL_H}
                    width={SLOT - 8}
                    height={LABEL_H + ROW.leg + 8}
                    rx="8"
                    fill="transparent"
                    className="hotspot-ring"
                />
                {glyph}
            </Hotspot>
            <PartLabel x={gx} y={bbY} part={part} width={SLOT} />
        </g>
    );
}

/** One channel of the relay module. */
function RelayChannel({
    part,
    pin,
    x,
    y,
    index,
    selected,
    onSelect,
    onActivate,
}: {
    part: Part;
    pin: PinSnapshot | undefined;
    x: number;
    y: number;
    index: number;
    selected: boolean;
    onSelect: () => void;
    onActivate: () => void;
}) {
    const on = partActive(part, pin);
    const state = partStateLabel(part, on, pin).toLowerCase();
    return (
        <Hotspot
            label={`${part.label}, Relay on GPIO ${part.pin}, ${state}. Toggle it.`}
            selected={selected}
            onSelect={onSelect}
            onActivate={onActivate}
        >
            <rect x={x - 6} y={y + 8} width="104" height="160" rx="6" fill="transparent" className="hotspot-ring" />
            {/* Screw terminal */}
            <rect x={x + 6} y={y + 12} width="80" height="22" rx="2" fill="#2a8a52" />
            {[0, 1, 2].map((t) => (
                <circle key={t} cx={x + 20 + t * 26} cy={y + 23} r="6" fill="#c8ccd0" stroke="#7d8388" />
            ))}
            {/* Relay can */}
            <rect x={x} y={y + 42} width="92" height="76" rx="3" fill="#2a64d8" stroke="#1a3f8f" />
            <text x={x + 46} y={y + 76} textAnchor="middle" className="fill-white/80 font-mono text-[11px]">
                K{index + 1}
            </text>
            <text x={x + 46} y={y + 92} textAnchor="middle" className="fill-white/50 font-mono text-[9px]">
                5V DC
            </text>
            {/* Contact: open or closed */}
            <g stroke="#e8edf5" strokeWidth="2.5" strokeLinecap="round">
                <circle cx={x + 26} cy={y + 104} r="2.5" fill="#e8edf5" />
                <circle cx={x + 66} cy={y + 104} r="2.5" fill="#e8edf5" />
                <line x1={x + 26} y1={y + 104} x2={x + 64} y2={on ? y + 104 : y + 92} className="relay-arm" />
            </g>
            {/* Indicator LED */}
            {on && <circle cx={x + 16} cy={y + 140} r="10" fill="#ff3a2a" filter="url(#glow)" opacity="0.9" />}
            <rect x={x + 10} y={y + 135} width="12" height="9" rx="2" fill={on ? '#ff5a46' : '#5a1f1b'} />
            <text x={x + 30} y={y + 144} className="fill-white/70 font-mono text-[10px]">
                IN{index + 1}
            </text>
        </Hotspot>
    );
}

function Breadboard({ bb }: { bb: Layout['bb'] }) {
    const inner = { x: bb.x + 10, w: bb.w - 20 };
    const holeRows = (first: number) => (
        <rect x={inner.x} y={bb.y + first - 6} width={inner.w} height={HOLE * 5} fill="url(#bb-holes)" />
    );
    const rail = (plus: number, minus: number) => (
        <g>
            <rect x={inner.x} y={bb.y + plus - 6} width={inner.w} height={minus - plus + HOLE} fill="url(#rail-holes)" />
            <line
                x1={inner.x}
                x2={inner.x + inner.w}
                y1={bb.y + plus - 8}
                y2={bb.y + plus - 8}
                stroke="#d1453b"
                strokeWidth="1.5"
            />
            <line
                x1={inner.x}
                x2={inner.x + inner.w}
                y1={bb.y + minus + 8}
                y2={bb.y + minus + 8}
                stroke="#3b6fd1"
                strokeWidth="1.5"
            />
            <text x={bb.x + 3} y={bb.y + plus + 4} className="fill-red-700 text-[11px] font-bold">
                +
            </text>
            <text x={bb.x + 3} y={bb.y + minus + 4} className="fill-blue-700 text-[11px] font-bold">
                −
            </text>
        </g>
    );
    return (
        <g>
            <defs>
                <pattern id="bb-holes" x={inner.x} y={bb.y} width={HOLE} height={HOLE} patternUnits="userSpaceOnUse">
                    <rect x="4" y="4" width="5" height="5" rx="1" fill={PART.hole} />
                </pattern>
                <pattern
                    id="rail-holes"
                    x={inner.x}
                    y={bb.y + ROW.topPlus - 6}
                    width={HOLE}
                    height={ROW.topMinus - ROW.topPlus}
                    patternUnits="userSpaceOnUse"
                >
                    <rect x="4" y="4" width="5" height="5" rx="1" fill={PART.hole} />
                </pattern>
            </defs>
            <g filter="url(#drop)">
                <rect x={bb.x} y={bb.y} width={bb.w} height={bb.h} rx="6" fill={PART.breadboard} />
            </g>
            {rail(ROW.topPlus, ROW.topMinus)}
            {holeRows(ROW.upper)}
            <rect x={bb.x + 6} y={bb.y + ROW.channel} width={bb.w - 12} height="7" rx="2" fill="#d6d0c2" />
            {holeRows(ROW.lower)}
            {rail(ROW.plus, ROW.minus)}
        </g>
    );
}

export default function BoardScene({
    board,
    pins,
    header,
    telemetry,
    wiring,
    selection,
    onSelect,
    onActivatePart,
    onToggleAct,
}: Props) {
    const byBcm = new Map(pins.map((p) => [p.bcm, p]));
    const physicalOf = (bcm: number) => header.find((h) => h.bcm === bcm)?.physical ?? 0;
    const isSelected = (part: Part) => selection.type === 'part' && selection.name === part.name;
    const select = (part: Part) => () => onSelect({ type: 'part', name: part.name });

    // One lane for each wire to the header: ground, 5V for relays, and each part.
    const hasRelays = wiring.some((p) => p.kind === 'relay');
    const wired = wiring.filter((p) => physicalOf(p.pin) > 0);
    const laneCount = 1 + (hasRelays ? 1 : 0) + wired.length;
    const layout = sceneLayout(wiring, laneCount, boardExtent(board.shape));
    const { bb, mod } = layout;

    // Module input header: GND, IN1 to INn, VCC.
    const modPin = (i: number) => ({ x: (mod?.x ?? 0) + 30 + i * 15, y: (mod?.y ?? 0) + MOD_H - 14 });
    const relayIndex = new Map(layout.relays.map((p, i) => [p.name, i]));
    const slotIndex = new Map(layout.onBoard.map((p, i) => [p.name, i]));

    const minusY = bb.y + ROW.minus;
    const groundPin = headerPos(6);
    const wires: HeaderWire[] = [
        {
            key: 'gnd',
            physical: 6,
            to: { x: Math.min(Math.max(groundPin.x + 4, bb.x + 24), bb.x + bb.w - 24), y: minusY },
            color: WIRE_GROUND,
            live: false,
        },
        ...(hasRelays
            ? [{ key: '5v', physical: 2, to: modPin(layout.relays.length + 1), color: WIRE_POWER, live: false }]
            : []),
        ...wired.map((part) => {
            const snap = byBcm.get(part.pin);
            const relay = relayIndex.get(part.name);
            const to =
                relay !== undefined
                    ? modPin(relay + 1)
                    : { x: layout.slotX(slotIndex.get(part.name) ?? 0) - 7, y: bb.y + ROW.jumper };
            return {
                key: part.name,
                physical: physicalOf(part.pin),
                to,
                color: WIRE_COLORS[wiring.indexOf(part) % WIRE_COLORS.length],
                live: partActive(part, snap) || Boolean(snap?.pwm),
            };
        }),
    ];

    const spans = wires.map((w) => ({ pin: headerPos(w.physical).x + exitDx(w.physical), to: w.to.x }));
    const spanKey = JSON.stringify(spans);
    // Compute the order again only when a wire moves. `spanKey` holds the spans.
    const order = useMemo(() => laneOrder(spans), [spanKey]);
    const laneOf = new Map(order.map((wire, lane) => [wire, layout.firstLane + lane * LANE_GAP]));

    const behind = (
        <>
            <defs>
                <radialGradient id="led-on" cx="45%" cy="40%" r="60%">
                    <stop offset="0%" stopColor="#fff2e0" />
                    <stop offset="35%" stopColor="#ff5a3c" />
                    <stop offset="100%" stopColor="#c21d10" />
                </radialGradient>
                <radialGradient id="led-off" cx="45%" cy="40%" r="60%">
                    <stop offset="0%" stopColor="#d88a80" />
                    <stop offset="100%" stopColor="#6e1d17" />
                </radialGradient>
            </defs>

            <Breadboard bb={bb} />

            {/* Each part on the breadboard: ground from its second leg to the minus rail */}
            {layout.onBoard.map((part, i) => {
                const x = layout.slotX(i) + 7;
                return part.kind === 'led' ? (
                    <Resistor key={`gnd-${part.name}`} x={x} y1={bb.y + ROW.jumper} y2={minusY} />
                ) : (
                    <Wire key={`gnd-${part.name}`} d={`M ${x} ${bb.y + ROW.jumper} L ${x} ${minusY}`} color={WIRE_GROUND} />
                );
            })}
            {layout.onBoard.map((part, i) => (
                <PartNode
                    key={part.name}
                    part={part}
                    pin={byBcm.get(part.pin)}
                    gx={layout.slotX(i)}
                    bbY={bb.y}
                    selected={isSelected(part)}
                    onSelect={select(part)}
                    onActivate={() => onActivatePart(part)}
                />
            ))}

            {mod && (
                <>
                    <g filter="url(#drop)">
                        <rect x={mod.x} y={mod.y} width={mod.w} height={mod.h} rx="6" fill={PART.relayPcb} />
                    </g>
                    {layout.relays.map((part, i) => (
                        <g key={part.name}>
                            <RelayChannel
                                part={part}
                                pin={byBcm.get(part.pin)}
                                x={mod.x + 20 + i * CH_W}
                                y={mod.y}
                                index={i}
                                selected={isSelected(part)}
                                onSelect={select(part)}
                                onActivate={() => onActivatePart(part)}
                            />
                            <PartLabel x={mod.x + 66 + i * CH_W} y={bb.y} part={part} width={CH_W} />
                        </g>
                    ))}
                    {['GND', ...layout.relays.map((_, i) => `IN${i + 1}`), 'VCC'].map((name, i) => {
                        const { x, y } = modPin(i);
                        return (
                            <g key={name}>
                                <rect x={x - 5} y={y - 5} width="10" height="10" fill={COLOR.gold} stroke={COLOR.goldDark} />
                                <text x={x} y={y - 9} textAnchor="middle" className="fill-white/60 font-mono text-[7px]">
                                    {name}
                                </text>
                            </g>
                        );
                    })}
                    {/* Module ground from the minus rail */}
                    <Wire
                        d={`M ${bb.x + bb.w - 16} ${minusY} L ${bb.x + bb.w - 16} ${bb.y + bb.h + 7} L ${modPin(0).x} ${bb.y + bb.h + 7} L ${modPin(0).x} ${modPin(0).y}`}
                        color={WIRE_GROUND}
                    />
                </>
            )}
        </>
    );

    const over = (
        <>
            {wires.map((wire, i) => (
                <Wire
                    key={wire.key}
                    d={route(headerPos(wire.physical), exitDx(wire.physical), laneOf.get(i) ?? layout.firstLane, wire.to)}
                    color={wire.color}
                    live={wire.live}
                />
            ))}
            {/* Dupont housings on used pins */}
            {[...new Set(wires.map((w) => w.physical))].map((physical) => {
                const { x, y } = headerPos(physical);
                return (
                    <rect
                        key={physical}
                        x={x - 9}
                        y={y - 10}
                        width="18"
                        height="20"
                        rx="2"
                        fill="#0d0e10"
                        stroke="#2a2c31"
                        pointerEvents="none"
                    />
                );
            })}
        </>
    );

    const names = wiring.map((p) => `${p.label || p.name} (${KIND_LABEL[p.kind]})`).join(', ');

    return (
        <PiBoard
            board={board}
            pins={pins}
            header={header}
            telemetry={telemetry}
            selectedPin={selection.type === 'pin' ? selection.physical : null}
            actSelected={selection.type === 'act'}
            onSelectPin={(physical) => onSelect({ type: 'pin', physical })}
            onSelectAct={() => onSelect({ type: 'act' })}
            onToggleAct={onToggleAct}
            label={`${board.name} wired to ${names}`}
            viewBox={layout.viewBox}
            behind={behind}
            over={over}
        />
    );
}
