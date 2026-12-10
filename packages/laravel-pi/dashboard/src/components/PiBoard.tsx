import type { KeyboardEvent, ReactNode } from 'react';
import type { BoardInfo, BoardShape } from '../lib/board';
import type { HeaderPin, PinSnapshot, Telemetry } from '../lib/gpio';

/**
 * Top-down drawing of a Raspberry Pi with its 40-pin header.
 *
 * Board geometry is to scale (10 px per mm, 2.54 mm header pitch). There are
 * three shapes (see `lib/board.ts`): the 65 x 30 mm Zero, and the 85 x 56 mm
 * `full` (Pi 4 layout) and `pi5` boards. The top-left corner of each board is
 * at `BOARD_ORIGIN`. The cutting mat fills the `viewBox`, so a scene can
 * add parts in `behind` and jumper wires in `over`.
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

const METAL = { fill: '#b7bdc2', stroke: '#7b8288' };
const CHIP = { fill: '#1d1e21', stroke: '#0b0b0c' };
const FPC = { fill: '#e1d6bd', stroke: '#8d8063', slot: '#2a2c30' };

export const BOARD_ORIGIN = { x: 175, y: 300 };

const BOARD_SIZE: Record<BoardShape, { w: number; h: number }> = {
    zero: { w: 650, h: 300 },
    full: { w: 850, h: 560 },
    pi5: { w: 850, h: 560 },
};

/** The board outline, without the ports that stick out. */
export function boardRect(shape: BoardShape) {
    return { ...BOARD_ORIGIN, ...BOARD_SIZE[shape] };
}

/**
 * The right and bottom limits of the drawing: the ports that stick out, plus a
 * margin. A scene puts the breadboard to the right of `right`.
 */
export function boardExtent(shape: BoardShape) {
    return shape === 'zero' ? { right: 880, bottom: 640 } : { right: 1100, bottom: 915 };
}

/** Only the Pi. */
export function boardViewBox(shape: BoardShape) {
    const { right, bottom } = boardExtent(shape);
    return `120 262 ${right - 120} ${bottom - 262}`;
}

/** The whole scene. */
export const SCENE_VIEWBOX = '0 0 1000 640';

// The header is the one geometry that all shapes share. On every board its
// center is 32.5 mm from the left edge and 3.5 mm from the top edge. Pin 1
// sits at the left of the inner row, even pins run along the board edge.
export const HEADER_X0 = 255;
export const PITCH = 25.4;
export const ROW_EDGE = 323;
export const ROW_INNER = 348;

/** Scene position of a header pin, by physical number. Wires start here. */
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

interface BodyProps {
    board: BoardInfo;
    telemetry: Telemetry;
    actSelected: boolean;
    onSelectAct: () => void;
    onToggleAct: () => void;
}

/** The onboard ACT LED. Click it to toggle the LED. */
function ActLed({
    cx,
    cy,
    on,
    selected,
    onSelect,
    onToggle,
}: {
    cx: number;
    cy: number;
    on: boolean;
    selected: boolean;
    onSelect: () => void;
    onToggle: () => void;
}) {
    return (
        <Hotspot
            label={`Onboard ACT LED, ${on ? 'on' : 'off'}. Toggle it.`}
            selected={selected}
            onSelect={onSelect}
            onActivate={onToggle}
        >
            <circle cx={cx} cy={cy} r="20" fill="transparent" className="hotspot-ring" />
            {on && <circle cx={cx} cy={cy} r="14" fill="#47f07a" filter="url(#glow)" />}
            <rect
                x={cx - 7}
                y={cy - 5}
                width="14"
                height="9"
                rx="1.5"
                fill={on ? '#9dffbd' : '#2f6e45'}
                stroke="#164a2a"
            />
        </Hotspot>
    );
}

/** The SoC: a metal square with the chip name and the memory use of the app. */
function Soc({
    x,
    y,
    size,
    board,
    telemetry,
}: {
    x: number;
    y: number;
    size: number;
    board: BoardInfo;
    telemetry: Telemetry;
}) {
    const cx = x + size / 2;
    const cy = y + size / 2;
    return (
        <g>
            <rect x={x} y={y} width={size} height={size} rx="6" fill="url(#soc)" stroke="#6d7377" />
            <text x={cx} y={cy - 5} textAnchor="middle" className="fill-zinc-700 font-mono text-[15px] font-bold">
                {board.chip}
            </text>
            <text x={cx} y={cy + 15} textAnchor="middle" className="fill-zinc-600 font-mono text-[10px]">
                {telemetry.is_hardware ? `${telemetry.process_rss_mb.toFixed(1)} MB in use by app` : 'Simulated'}
            </text>
        </g>
    );
}

function MountingHoles({ holes }: { holes: number[][] }) {
    return (
        <>
            {holes.map(([cx, cy]) => (
                <g key={`${cx}-${cy}`}>
                    <circle cx={cx} cy={cy} r="20" fill={COLOR.gold} opacity="0.85" />
                    <circle cx={cx} cy={cy} r="13" fill={COLOR.mat} />
                </g>
            ))}
        </>
    );
}

/** Pi Zero, Zero W, and Zero 2 W: 65 x 30 mm. */
function ZeroBody({ board, telemetry, actSelected, onSelectAct, onToggleAct }: BodyProps) {
    const pcb = boardRect('zero');
    return (
        <>
            <g filter="url(#drop)">
                <rect
                    x={pcb.x}
                    y={pcb.y}
                    width={pcb.w}
                    height={pcb.h}
                    rx="30"
                    fill={COLOR.pcb}
                    stroke={COLOR.pcbEdge}
                    strokeWidth="2"
                />
            </g>
            <MountingHoles
                holes={[
                    [210, 335],
                    [790, 335],
                    [210, 565],
                    [790, 565],
                ]}
            />
            {/* Copper traces, for texture */}
            <g stroke="#2a7f49" strokeWidth="2" fill="none" opacity="0.8">
                <path d="M 300 372 L 300 420 L 440 420" />
                <path d="M 360 372 L 360 400 L 440 400" />
                <path d="M 600 470 L 690 470 L 690 380" />
                <path d="M 600 500 L 720 500 L 740 520" />
                <path d="M 520 545 L 520 575" />
            </g>
            {/* microSD */}
            <rect x="158" y="410" width="60" height="92" rx="4" fill={METAL.fill} stroke={METAL.stroke} />
            <rect x="150" y="420" width="26" height="72" rx="3" fill="#2a2c30" />
            <Soc x={440} y={378} size={150} board={board} telemetry={telemetry} />
            {/* Wireless antenna */}
            <path
                d="M 640 400 h 14 v 30 h 14 v -30 h 14 v 30 h 14 v -30 h 14 v 30"
                stroke={COLOR.gold}
                strokeWidth="3"
                fill="none"
                opacity="0.7"
            />
            {/* CSI connector */}
            <rect x="790" y="395" width="40" height="110" rx="3" fill={FPC.fill} stroke={FPC.stroke} />
            <rect x="808" y="400" width="18" height="100" fill={FPC.slot} />
            {/* Bottom edge connectors */}
            <rect x="268" y="566" width="62" height="42" rx="4" fill={METAL.fill} stroke={METAL.stroke} />
            <rect x="565" y="572" width="48" height="36" rx="4" fill={METAL.fill} stroke={METAL.stroke} />
            <rect x="690" y="572" width="48" height="36" rx="4" fill={METAL.fill} stroke={METAL.stroke} />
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
                    {board.name}
                </text>
                <text x="752" y="530" textAnchor="middle">
                    ACT
                </text>
            </g>
            <ActLed
                cx={752}
                cy={556}
                on={telemetry.onboard_led_on}
                selected={actSelected}
                onSelect={onSelectAct}
                onToggle={onToggleAct}
            />
        </>
    );
}

/** A port seen from the top: a box with a label. */
function Port({
    x,
    y,
    w,
    h,
    label,
    fill = METAL.fill,
    stroke = METAL.stroke,
    ink = 'fill-zinc-700',
}: {
    x: number;
    y: number;
    w: number;
    h: number;
    label: string;
    fill?: string;
    stroke?: string;
    ink?: string;
}) {
    return (
        <g>
            <rect x={x} y={y} width={w} height={h} rx="4" fill={fill} stroke={stroke} strokeWidth="1.5" />
            <text
                x={x + w / 2}
                y={y + h / 2 + 4}
                textAnchor="middle"
                className={`${ink} font-mono text-[11px] font-semibold`}
            >
                {label}
            </text>
        </g>
    );
}

/** A ribbon cable socket, long side vertical. The label goes to the right, or above with `above`. */
function Fpc({ x, y, h, label, above }: { x: number; y: number; h: number; label?: string; above?: boolean }) {
    return (
        <g>
            <rect x={x} y={y} width="30" height={h} rx="3" fill={FPC.fill} stroke={FPC.stroke} />
            <rect x={x + 12} y={y + 5} width="13" height={h - 10} fill={FPC.slot} />
            {label && (
                <text
                    x={above ? x + 15 : x + 40}
                    y={above ? y - 8 : y + h / 2 + 4}
                    textAnchor={above ? 'middle' : 'start'}
                    className="fill-[#e9f0e4] font-mono text-[11px]"
                >
                    {label}
                </text>
            )}
        </g>
    );
}

/**
 * The 85 x 56 mm boards. `full` has the Pi 4 layout: two USB stacks and
 * Ethernet on the right edge, USB-C power, two micro-HDMI, and audio on the
 * bottom edge. `pi5` puts Ethernet at the top right, has no audio jack, and
 * adds the RP1 chip, two MIPI sockets, and the PCIe socket.
 */
function LargeBody({ board, telemetry, actSelected, onSelectAct, onToggleAct }: BodyProps) {
    const pi5 = board.shape === 'pi5';
    const pcb = boardRect(board.shape);
    const right = pcb.x + pcb.w;
    const bottom = pcb.y + pcb.h;
    // Ports stick out 2.5 mm past the right edge and 1.5 mm past the bottom edge.
    const usb = (y: number, label: string) => <Port x={right - 155} y={y} w={180} h={131} label={label} />;
    const ethernet = (y: number) => <Port x={right - 195} y={y} w={220} h={160} label="ETHERNET" />;
    const usb3Blue = '#2f6fd6';

    return (
        <>
            <g filter="url(#drop)">
                <rect
                    x={pcb.x}
                    y={pcb.y}
                    width={pcb.w}
                    height={pcb.h}
                    rx="30"
                    fill={COLOR.pcb}
                    stroke={COLOR.pcbEdge}
                    strokeWidth="2"
                />
            </g>
            <MountingHoles
                holes={[
                    [210, 335],
                    [790, 335],
                    [210, 825],
                    [790, 825],
                ]}
            />
            {/* Copper traces, for texture */}
            <g stroke="#2a7f49" strokeWidth="2" fill="none" opacity="0.8">
                <path d="M 300 372 L 300 470 L 395 560" />
                <path d="M 360 372 L 360 440 L 420 500 L 420 520" />
                <path d="M 545 560 L 580 560" />
                <path d="M 545 640 L 600 640 L 640 680" />
                <path d="M 470 670 L 470 790" />
                <path d="M 760 600 L 860 600" />
                <path d="M 760 450 L 860 450" />
            </g>
            {/* microSD, under the board */}
            <rect x="152" y="520" width="26" height="120" rx="3" fill="#2a2c30" />
            {/* Wireless module */}
            <rect x="240" y="395" width="110" height="120" rx="4" fill={METAL.fill} stroke={METAL.stroke} />
            <text x="295" y="459" textAnchor="middle" className="fill-zinc-600 font-mono text-[10px]">
                Wi-Fi
            </text>

            <Soc x={395} y={520} size={150} board={board} telemetry={telemetry} />
            {/* Memory */}
            <rect x="580" y="525" width={pi5 ? 95 : 130} height="100" rx="3" fill={CHIP.fill} stroke={CHIP.stroke} />

            {pi5 ? (
                <>
                    {/* RP1 I/O chip */}
                    <rect x="700" y="525" width="100" height="100" rx="4" fill="#2b2d31" stroke={CHIP.stroke} />
                    <text x="750" y="580" textAnchor="middle" className="fill-zinc-300 font-mono text-[14px] font-bold">
                        RP1
                    </text>
                    {/* Right edge */}
                    {ethernet(322)}
                    {usb(525, 'USB 3')}
                    {usb(705, 'USB 2')}
                    <rect x={right + 21} y="531" width="4" height="119" fill={usb3Blue} />
                    {/* Left edge: PCIe */}
                    <Fpc x={185} y={540} h={170} label="PCIe" />
                    {/* Two MIPI sockets, for a camera or a display */}
                    <Fpc x={625} y={665} h={170} />
                    <Fpc x={680} y={665} h={170} />
                    <text x="672" y="655" textAnchor="middle" className="fill-[#e9f0e4] font-mono text-[11px]">
                        MIPI 0 · 1
                    </text>
                </>
            ) : (
                <>
                    {/* Right edge */}
                    {usb(325, 'USB 2')}
                    {usb(505, 'USB 3')}
                    {ethernet(678)}
                    <rect x={right + 21} y="511" width="4" height="119" fill={usb3Blue} />
                    {/* Left edge: display */}
                    <Fpc x={185} y={540} h={170} label="DSI" />
                    {/* Camera */}
                    <Fpc x={625} y={660} h={170} label="CSI" above />
                    {/* Audio jack */}
                    <Port x={680} y={745} w={70} h={130} label="AV" fill={CHIP.fill} stroke="#000" ink="fill-zinc-400" />
                </>
            )}

            {/* Bottom edge */}
            <Port x={242} y={bottom - 65} w={90} h={80} label="PWR" />
            <Port x={400} y={bottom - 60} w={70} h={75} label="HDMI0" />
            <Port x={535} y={bottom - 60} w={70} h={75} label="HDMI1" />

            <text x="395" y="490" className="fill-[#e9f0e4] text-[16px] font-semibold">
                {board.name}
            </text>
            <text x="248" y="764" className="fill-[#e9f0e4] font-mono text-[11px]">
                ACT
            </text>
            <ActLed
                cx={222}
                cy={760}
                on={telemetry.onboard_led_on}
                selected={actSelected}
                onSelect={onSelectAct}
                onToggle={onToggleAct}
            />
        </>
    );
}

interface Props {
    board: BoardInfo;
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
    /** The visible area. The cutting mat fills it. */
    viewBox?: string;
    /** Drawn under the Pi, such as a breadboard and its parts. */
    behind?: ReactNode;
    /** Drawn over the header, such as jumper wires. */
    over?: ReactNode;
}

export default function PiBoard({
    board,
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
    behind,
    over,
}: Props) {
    const [matX, matY, matW, matH] = viewBox.split(/\s+/).map(Number);
    const matBottom = matY + matH;
    // Ruler ticks every 2.5 mm on fixed scene positions, a long tick every 10 mm.
    const tick0 = Math.ceil(matX / 25) * 25;
    const byBcm = new Map(pins.map((p) => [p.bcm, p]));
    const body = { board, telemetry, actSelected, onSelectAct, onToggleAct };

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
            <rect x={matX} y={matY} width={matW} height={matH} fill={COLOR.mat} />
            <rect x={matX} y={matY} width={matW} height={matH} fill="url(#mat-major)" />
            {Array.from({ length: Math.floor((matX + matW - tick0) / 25) + 1 }, (_, i) => tick0 + i * 25).map((x) => (
                <line
                    key={x}
                    x1={x}
                    y1={matBottom}
                    x2={x}
                    y2={x % 100 === 0 ? matBottom - 14 : matBottom - 8}
                    stroke="#6fa39a"
                    strokeWidth="1"
                />
            ))}

            {behind}

            {board.shape === 'zero' ? <ZeroBody {...body} /> : <LargeBody {...body} />}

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
