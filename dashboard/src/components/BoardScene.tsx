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
import PiBoard, { COLOR, Hotspot, headerPos } from './PiBoard';

/**
 * The Pi Zero 2 W drawing (`PiBoard`) wired to the parts in `wiring`.
 *
 * The Pi sits on the left. A breadboard on the right holds one glyph per part,
 * in one column for up to 4 parts and in two columns after that. A jumper
 * runs from each part to its header pin.
 */

export type Selection = { type: 'act' } | { type: 'pin'; physical: number } | { type: 'part'; name: string };

interface Props {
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

// Layout, in scene units. The Pi spans x 175 to 825 and y 300 to 600.
const PI_BOTTOM = 600;
const BB_X = 880;
const RAIL_W = 40;
const PAD = 14;
const CELL_W = 180;
const CELL_H = 130;
const HOLE = 13;

export function sceneLayout(count: number) {
    const cols = count <= 4 ? 1 : 2;
    const rows = Math.max(1, Math.ceil(count / cols));
    const bbW = RAIL_W * 2 + PAD * 2 + cols * CELL_W;
    const bbH = rows * CELL_H + PAD * 2;
    const bbY = rows <= 4 ? PI_BOTTOM - bbH : 40;
    const width = BB_X + bbW + 50;
    const height = Math.max(640, bbY + bbH + 40);
    const top = Math.min(bbY - 40, 200);
    return {
        cols,
        rows,
        bb: { x: BB_X, y: bbY, w: bbW, h: bbH },
        main: { x: BB_X + RAIL_W + PAD, y: bbY + PAD },
        width,
        height,
        viewBox: `120 ${top} ${width - 120} ${height - top}`,
        // Hole columns of the rails: [plus, minus].
        leftRail: [BB_X + 13, BB_X + 27],
        rightRail: [BB_X + bbW - 13, BB_X + bbW - 27],
    };
}

function cellOf(index: number, layout: ReturnType<typeof sceneLayout>) {
    const col = index % layout.cols;
    const row = Math.floor(index / layout.cols);
    const x = layout.main.x + col * CELL_W;
    const y = layout.main.y + row * CELL_H;
    const gx = x + CELL_W / 2 + 8;
    const gy = y + 42;
    const legY = y + 88;
    return { col, row, x, y, gx, gy, legY };
}

type Cell = ReturnType<typeof cellOf>;

function Wire({ d, color, live }: { d: string; color: string; live?: boolean }) {
    return (
        <g>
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

/** A jumper from a header pin up and over to a breadboard hole. */
function jumper(from: { x: number; y: number }, to: { x: number; y: number }, index: number) {
    const lift = 70 + (index % 6) * 14;
    return `M ${from.x} ${from.y} C ${from.x} ${from.y - lift}, ${to.x - 170} ${to.y}, ${to.x} ${to.y}`;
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

function RelayGlyph({ cell, on }: { cell: Cell; on: boolean }) {
    const { gx, gy } = cell;
    return (
        <g>
            <Legs cell={cell} from={gy + 32} />
            <g filter="url(#drop)">
                <rect x={gx - 54} y={gy - 30} width="108" height="62" rx="4" fill={PART.relayPcb} />
            </g>
            {/* Relay can */}
            <rect x={gx - 46} y={gy - 24} width="54" height="42" rx="3" fill="#2a64d8" stroke="#1a3f8f" />
            <text x={gx - 19} y={gy + 1} textAnchor="middle" className="fill-white/70 font-mono text-[9px]">
                5V DC
            </text>
            {/* Contact: open or closed */}
            <g stroke="#e8edf5" strokeWidth="2.5" strokeLinecap="round">
                <circle cx={gx + 18} cy={gy - 6} r="2.5" fill="#e8edf5" />
                <circle cx={gx + 44} cy={gy - 6} r="2.5" fill="#e8edf5" />
                <line x1={gx + 18} y1={gy - 6} x2={gx + 42} y2={on ? gy - 6 : gy - 17} className="relay-arm" />
            </g>
            {/* Indicator LED */}
            {on && <circle cx={gx + 30} cy={gy + 18} r="9" fill="#ff3a2a" filter="url(#glow)" opacity="0.9" />}
            <rect x={gx + 25} y={gy + 14} width="11" height="8" rx="2" fill={on ? '#ff5a46' : '#5a1f1b'} />
            {[gx - 7, gx + 7].map((x) => (
                <rect key={x} x={x - 4} y={gy + 26} width="8" height="8" fill={COLOR.gold} stroke={COLOR.goldDark} />
            ))}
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

function PartNode({
    part,
    pin,
    cell,
    selected,
    onSelect,
    onActivate,
}: {
    part: Part;
    pin: PinSnapshot | undefined;
    cell: Cell;
    selected: boolean;
    onSelect: () => void;
    onActivate: () => void;
}) {
    const rawActive = partActive(part, pin);
    // Hold short pulses, chimes, and presses long enough to see.
    const active = useHeld(rawActive, part.kind === 'buzzer' ? 500 : part.kind === 'button' ? 300 : 0);
    const state = partStateLabel(part, active, pin).toLowerCase();
    const verb = { led: 'Toggle it', output: 'Toggle it', relay: 'Toggle it', button: 'Press it', buzzer: 'Play a chime', input: 'Show details' }[part.kind];
    const { x, y, gx, legY } = cell;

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
        case 'relay':
            glyph = <RelayGlyph cell={cell} on={active} />;
            break;
        case 'input':
            glyph = <InputGlyph cell={cell} on={active} />;
            break;
        default:
            glyph = <OutputGlyph cell={cell} on={active} />;
    }

    return (
        <g>
            {/* Connected strip from the jumper hole to the signal leg */}
            <rect x={gx - 7 - HOLE * 2 - 4} y={legY - 4} width={HOLE * 2 + 8} height="8" rx="2" fill={PART.strip} />
            <rect x={gx + 7 - 4} y={legY - 4} width={HOLE * 2 + 8} height="8" rx="2" fill={PART.strip} />
            <Socket x={gx - 7} y={legY} />
            <Socket x={gx + 7} y={legY} />
            <Hotspot
                label={`${part.label}, ${KIND_LABEL[part.kind]} on GPIO ${part.pin}, ${state}. ${verb}.`}
                selected={selected}
                onSelect={onSelect}
                onActivate={part.kind === 'input' ? undefined : onActivate}
            >
                <rect
                    x={x + 10}
                    y={y + 2}
                    width={CELL_W - 20}
                    height={legY - y + 6}
                    rx="8"
                    fill="transparent"
                    className="hotspot-ring"
                />
                {glyph}
            </Hotspot>
            {/* Label plate, so the text reads over the holes */}
            <rect x={x + 16} y={y + 97} width={CELL_W - 32} height="31" rx="4" fill={PART.breadboard} />
            <text x={x + CELL_W / 2} y={y + 111} textAnchor="middle" className="fill-zinc-800 text-[13px] font-semibold">
                {truncate(part.label || part.name, 22)}
            </text>
            <text x={x + CELL_W / 2} y={y + 124} textAnchor="middle" className="fill-zinc-600 font-mono text-[10px]">
                GPIO {part.pin} · {KIND_LABEL[part.kind].toLowerCase()}
            </text>
        </g>
    );
}

export default function BoardScene({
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
    const layout = sceneLayout(wiring.length);
    const { bb } = layout;
    const cells = wiring.map((_, i) => cellOf(i, layout));
    const isSelected = (part: Part) => selection.type === 'part' && selection.name === part.name;

    // Ground rail on each side, used by the parts in the nearest column.
    const groundRail = (cell: Cell) =>
        layout.cols === 2 && cell.col === 0 ? layout.leftRail[1] : layout.rightRail[1];

    const usedPhysical = new Set<number>([6, ...wiring.map((p) => physicalOf(p.pin)).filter(Boolean)]);
    const ground = { x: layout.leftRail[1], y: bb.y + bb.h - 26 };

    const behind = (
        <>
            <defs>
                <pattern
                    id="bb-holes"
                    x={layout.main.x}
                    y={layout.main.y}
                    width={HOLE}
                    height={HOLE}
                    patternUnits="userSpaceOnUse"
                >
                    <rect x="4" y="4" width="5" height="5" rx="1" fill={PART.hole} />
                </pattern>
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

            {/* Breadboard */}
            <g filter="url(#drop)">
                <rect x={bb.x} y={bb.y} width={bb.w} height={bb.h} rx="6" fill={PART.breadboard} />
            </g>
            <rect
                x={layout.main.x}
                y={layout.main.y}
                width={layout.cols * CELL_W}
                height={bb.h - PAD * 2}
                fill="url(#bb-holes)"
            />
            {[layout.leftRail, layout.rightRail].map(([plus, minus], side) => (
                <g key={side}>
                    {[plus, minus].map((cx) =>
                        Array.from({ length: Math.floor((bb.h - 24) / HOLE) }, (_, i) => (
                            <rect
                                key={`${cx}-${i}`}
                                x={cx - 2.5}
                                y={bb.y + 14 + i * HOLE}
                                width="5"
                                height="5"
                                rx="1"
                                fill={PART.hole}
                            />
                        )),
                    )}
                    <line
                        x1={plus + (side === 0 ? -7 : 7)}
                        x2={plus + (side === 0 ? -7 : 7)}
                        y1={bb.y + 10}
                        y2={bb.y + bb.h - 10}
                        stroke="#d1453b"
                        strokeWidth="1.5"
                    />
                    <line
                        x1={minus + (side === 0 ? 7 : -7)}
                        x2={minus + (side === 0 ? 7 : -7)}
                        y1={bb.y + 10}
                        y2={bb.y + bb.h - 10}
                        stroke="#3b6fd1"
                        strokeWidth="1.5"
                    />
                    <text x={plus} y={bb.y + 10} textAnchor="middle" className="fill-red-700 text-[10px] font-bold">
                        +
                    </text>
                    <text x={minus} y={bb.y + 10} textAnchor="middle" className="fill-blue-700 text-[10px] font-bold">
                        −
                    </text>
                </g>
            ))}

            {/* Ground jumpers from each part to the nearest ground rail */}
            {cells.map((cell, i) => {
                const from = { x: cell.gx + 7 + HOLE * 2, y: cell.legY };
                const railX = groundRail(cell);
                const d =
                    railX > from.x
                        ? `M ${from.x} ${from.y} L ${railX} ${from.y}`
                        : `M ${from.x} ${from.y} C ${from.x} ${from.y + 22}, ${railX + 40} ${from.y + 26}, ${railX} ${from.y + 26}`;
                return <Wire key={`gnd-${wiring[i].name}`} d={d} color={WIRE_GROUND} />;
            })}
            {/* Bridge the two ground rails */}
            <Wire
                d={`M ${layout.leftRail[1]} ${bb.y + bb.h - 13} L ${layout.rightRail[1]} ${bb.y + bb.h - 13}`}
                color={WIRE_GROUND}
            />

            {wiring.map((part, i) => (
                <PartNode
                    key={part.name}
                    part={part}
                    pin={byBcm.get(part.pin)}
                    cell={cells[i]}
                    selected={isSelected(part)}
                    onSelect={() => onSelect({ type: 'part', name: part.name })}
                    onActivate={() => onActivatePart(part)}
                />
            ))}
        </>
    );

    const over = (
        <>
            {/* Ground from header pin 6 to the left ground rail */}
            <Wire d={jumper(headerPos(6), ground, 0)} color={WIRE_GROUND} />
            {wiring.map((part, i) => {
                const physical = physicalOf(part.pin);
                if (!physical) return null;
                const snap = byBcm.get(part.pin);
                const live = partActive(part, snap) || Boolean(snap?.pwm);
                const cell = cells[i];
                const to = { x: cell.gx - 7 - HOLE * 2, y: cell.legY };
                return (
                    <Wire
                        key={part.name}
                        d={jumper(headerPos(physical), to, i + 1)}
                        color={WIRE_COLORS[i % WIRE_COLORS.length]}
                        live={live}
                    />
                );
            })}
            {/* Dupont housings on used pins */}
            {[...usedPhysical].map((physical) => {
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
            pins={pins}
            header={header}
            telemetry={telemetry}
            selectedPin={selection.type === 'pin' ? selection.physical : null}
            actSelected={selection.type === 'act'}
            onSelectPin={(physical) => onSelect({ type: 'pin', physical })}
            onSelectAct={() => onSelect({ type: 'act' })}
            onToggleAct={onToggleAct}
            label={`Raspberry Pi Zero 2 W wired to ${names}`}
            viewBox={layout.viewBox}
            width={layout.width}
            height={layout.height}
            behind={behind}
            over={over}
        />
    );
}
