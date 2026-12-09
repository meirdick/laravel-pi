import type { KeyboardEvent, ReactNode } from 'react';
import type { HeaderPin, PinSnapshot, Telemetry } from '../lib/gpio';

/**
 * Top-down drawing of a Raspberry Pi Zero 2 W with its 40-pin header.
 *
 * Board geometry is to scale (10 px per mm, 65 x 30 mm board, 2.54 mm header
 * pitch). The Pi sits at x 175 to 825, y 300 to 600. The cutting mat fills
 * `width` x `height`, so a scene can add parts in `behind` and jumper wires
 * in `over`.
 */

export const COLOR = {
    mat: '#173a35',
    matLine: '#24504a',
    matMajor: '#2f655d',
    pcb: '#1d6a3a',
    pcbEdge: '#14512b',
    silk: '#e9f0e4',
    gold: '#d6ad52',
    goldDark: '#9a7426',
};

// Header: pin 1 sits at the left of the inner row, even pins run along the board edge.
const BOARD = { x: 175, y: 300, w: 650, h: 300 };
export const HEADER_X0 = 255;
export const PITCH = 25.4;
export const ROW_EDGE = 323;
export const ROW_INNER = 348;

/** The whole scene. */
export const SCENE_VIEWBOX = '0 0 1000 640';
/** Only the Pi. */
export const BOARD_VIEWBOX = '120 262 760 378';

export function headerPos(physical: number) {
    const col = Math.floor((physical - 1) / 2);
    return { x: HEADER_X0 + col * PITCH, y: physical % 2 === 1 ? ROW_INNER : ROW_EDGE };
}

export function Hotspot({
    label,
    selected,
    onSelect,
    onActivate,
    children,
}: {
    label: string;
    selected: boolean;
    onSelect: () => void;
    onActivate?: () => void;
    children: ReactNode;
}) {
    function onKeyDown(e: KeyboardEvent<SVGGElement>) {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
            onActivate?.();
        }
    }
    return (
        <g
            role="button"
            tabIndex={0}
            aria-label={label}
            aria-pressed={selected}
            className="board-hotspot cursor-pointer"
            onClick={() => {
                onSelect();
                onActivate?.();
            }}
            onKeyDown={onKeyDown}
        >
            {children}
        </g>
    );
}

interface Props {
    pins: PinSnapshot[];
    header: HeaderPin[];
    telemetry: Telemetry;
    /** Physical number of the selected header pin. */
    selectedPin: number | null;
    actSelected: boolean;
    onSelectPin: (physical: number) => void;
    onSelectAct: () => void;
    onToggleAct: () => void;
    label: string;
    viewBox?: string;
    /** Size of the cutting mat. */
    width?: number;
    height?: number;
    /** Drawn under the Pi, such as a breadboard and its parts. */
    behind?: ReactNode;
    /** Drawn over the header, such as jumper wires. */
    over?: ReactNode;
}

export default function PiBoard({
    pins,
    header,
    telemetry,
    selectedPin,
    actSelected,
    onSelectPin,
    onSelectAct,
    onToggleAct,
    label,
    viewBox = SCENE_VIEWBOX,
    width = 1000,
    height = 640,
    behind,
    over,
}: Props) {
    const byBcm = new Map(pins.map((p) => [p.bcm, p]));
    const actOn = telemetry.onboard_led_on;

    return (
        <svg viewBox={viewBox} className="block h-auto w-full select-none" role="group" aria-label={label}>
            <defs>
                <pattern id="mat-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                    <path d="M 20 0 L 0 0 0 20" fill="none" stroke={COLOR.matLine} strokeWidth="1" />
                </pattern>
                <pattern id="mat-major" width="100" height="100" patternUnits="userSpaceOnUse">
                    <rect width="100" height="100" fill="url(#mat-grid)" />
                    <path d="M 100 0 L 0 0 0 100" fill="none" stroke={COLOR.matMajor} strokeWidth="1.5" />
                </pattern>
                <linearGradient id="soc" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#d9dde0" />
                    <stop offset="55%" stopColor="#a9b0b5" />
                    <stop offset="100%" stopColor="#8a9296" />
                </linearGradient>
                <filter id="glow" x="-150%" y="-150%" width="400%" height="400%">
                    <feGaussianBlur stdDeviation="9" />
                </filter>
                <filter id="drop" x="-10%" y="-10%" width="120%" height="130%">
                    <feDropShadow dx="0" dy="6" stdDeviation="6" floodColor="#000" floodOpacity="0.45" />
                </filter>
            </defs>

            {/* Cutting mat */}
            <rect width={width} height={height} fill={COLOR.mat} />
            <rect width={width} height={height} fill="url(#mat-major)" />
            {Array.from({ length: Math.floor(width / 25) + 1 }, (_, i) => (
                <line
                    key={i}
                    x1={i * 25}
                    y1={height}
                    x2={i * 25}
                    y2={i % 4 === 0 ? height - 14 : height - 8}
                    stroke="#6fa39a"
                    strokeWidth="1"
                />
            ))}

            {behind}

            {/* Pi Zero 2 W */}
            <g filter="url(#drop)">
                <rect
                    x={BOARD.x}
                    y={BOARD.y}
                    width={BOARD.w}
                    height={BOARD.h}
                    rx="30"
                    fill={COLOR.pcb}
                    stroke={COLOR.pcbEdge}
                    strokeWidth="2"
                />
            </g>
            {/* Mounting holes */}
            {[
                [210, 335],
                [790, 335],
                [210, 565],
                [790, 565],
            ].map(([cx, cy]) => (
                <g key={`${cx}-${cy}`}>
                    <circle cx={cx} cy={cy} r="20" fill={COLOR.gold} opacity="0.85" />
                    <circle cx={cx} cy={cy} r="13" fill={COLOR.mat} />
                </g>
            ))}
            {/* Copper traces, for texture */}
            <g stroke="#2a7f49" strokeWidth="2" fill="none" opacity="0.8">
                <path d="M 300 372 L 300 420 L 440 420" />
                <path d="M 360 372 L 360 400 L 440 400" />
                <path d="M 600 470 L 690 470 L 690 380" />
                <path d="M 600 500 L 720 500 L 740 520" />
                <path d="M 520 545 L 520 575" />
            </g>
            {/* microSD */}
            <rect x="158" y="410" width="60" height="92" rx="4" fill="#b7bdc2" stroke="#7b8288" />
            <rect x="150" y="420" width="26" height="72" rx="3" fill="#2a2c30" />
            {/* SoC */}
            <rect x="440" y="378" width="150" height="150" rx="6" fill="url(#soc)" stroke="#6d7377" />
            <text x="515" y="448" textAnchor="middle" className="fill-zinc-700 font-mono text-[15px] font-bold">
                RP3A0
            </text>
            <text x="515" y="468" textAnchor="middle" className="fill-zinc-600 font-mono text-[10px]">
                {telemetry.is_hardware ? `${telemetry.process_rss_mb.toFixed(1)} MB in use by app` : 'Simulated'}
            </text>
            {/* Wireless antenna */}
            <path
                d="M 640 400 h 14 v 30 h 14 v -30 h 14 v 30 h 14 v -30 h 14 v 30"
                stroke={COLOR.gold}
                strokeWidth="3"
                fill="none"
                opacity="0.7"
            />
            {/* CSI connector */}
            <rect x="790" y="395" width="40" height="110" rx="3" fill="#e1d6bd" stroke="#8d8063" />
            <rect x="808" y="400" width="18" height="100" fill="#2a2c30" />
            {/* Bottom edge connectors */}
            <rect x="268" y="566" width="62" height="42" rx="4" fill="#b7bdc2" stroke="#7b8288" />
            <rect x="565" y="572" width="48" height="36" rx="4" fill="#b7bdc2" stroke="#7b8288" />
            <rect x="690" y="572" width="48" height="36" rx="4" fill="#b7bdc2" stroke="#7b8288" />
            <g className="fill-[#e9f0e4] font-mono text-[11px]">
                <text x="299" y="560" textAnchor="middle">
                    HDMI
                </text>
                <text x="589" y="566" textAnchor="middle">
                    USB
                </text>
                <text x="714" y="566" textAnchor="middle">
                    PWR
                </text>
                <text x="230" y="395" className="text-[14px] font-semibold">
                    Pi Zero 2 W
                </text>
                <text x="752" y="530" textAnchor="middle">
                    ACT
                </text>
            </g>
            {/* ACT LED */}
            <Hotspot
                label={`Onboard ACT LED, ${actOn ? 'on' : 'off'}. Toggle it.`}
                selected={actSelected}
                onSelect={onSelectAct}
                onActivate={onToggleAct}
            >
                <circle cx="752" cy="556" r="20" fill="transparent" className="hotspot-ring" />
                {actOn && <circle cx="752" cy="556" r="14" fill="#47f07a" filter="url(#glow)" />}
                <rect
                    x="745"
                    y="551"
                    width="14"
                    height="9"
                    rx="1.5"
                    fill={actOn ? '#9dffbd' : '#2f6e45'}
                    stroke="#164a2a"
                />
            </Hotspot>

            {/* 40-pin header */}
            <rect
                x={HEADER_X0 - 15}
                y={ROW_EDGE - 14}
                width={19 * PITCH + 30}
                height={ROW_INNER - ROW_EDGE + 28}
                rx="3"
                fill="#121316"
            />
            {header.map((pin) => {
                const { x, y } = headerPos(pin.physical);
                const snap = pin.bcm !== null ? byBcm.get(pin.bcm) : undefined;
                const high = snap?.level === 'high';
                const chosen = selectedPin === pin.physical;
                const name = snap ? `${snap.label} (GPIO ${snap.bcm}), ${snap.level}` : `${pin.name}, ${pin.alt}`;
                return (
                    <Hotspot
                        key={pin.physical}
                        label={`Pin ${pin.physical}: ${name}`}
                        selected={chosen}
                        onSelect={() => onSelectPin(pin.physical)}
                    >
                        <rect x={x - 11} y={y - 11} width="22" height="22" fill="transparent" />
                        {high && <circle cx={x} cy={y} r="10" fill="#ffe07a" filter="url(#glow)" />}
                        <rect
                            x={x - 5}
                            y={y - 5}
                            width="10"
                            height="10"
                            rx={pin.physical === 1 ? 0 : 1.5}
                            fill={high ? '#ffe9a6' : COLOR.gold}
                            stroke={chosen ? '#F53003' : COLOR.goldDark}
                            strokeWidth={chosen ? 3 : 1}
                        />
                    </Hotspot>
                );
            })}
            <text x={HEADER_X0 - 4} y={ROW_INNER + 26} className="fill-[#e9f0e4] font-mono text-[10px]">
                1
            </text>
            <text x={HEADER_X0 + 19 * PITCH - 8} y={ROW_EDGE - 18} className="fill-[#e9f0e4] font-mono text-[10px]">
                40
            </text>

            {over}
        </svg>
    );
}
