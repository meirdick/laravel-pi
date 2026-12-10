/**
 * The parts a wiring diagram can draw: their size, their pins, and their art.
 *
 * Coordinates are CSS pixels, as in Wokwi's diagram.json. For the Wokwi parts,
 * the size and the pin positions come from wokwi-elements (MIT), so a diagram
 * made in Wokwi lines up. Wokwi has no Raspberry Pi board, so
 * `board-raspberry-pi` is ours. A part type not in this list is drawn as a box.
 *
 * No DOM and no React: the dashboard and the site's build both import this.
 */

export interface PinDef {
    name: string;
    x: number;
    y: number;
    /** Shown on hover, such as "Pin 11 · GPIO 17". */
    title?: string;
}

export interface PartState {
    on?: boolean;
    /** Servo angle, 0 to 180. */
    angle?: number;
    /** Display text. */
    text?: string;
}

export interface DrawContext {
    attrs: Record<string, unknown>;
    state: PartState;
    /** Prefix for ids in <defs>, so two diagrams on a page do not clash. */
    uid: string;
}

export interface PartDef {
    title: string;
    role: 'board' | 'breadboard' | 'part';
    size: (attrs: Record<string, unknown>) => { w: number; h: number };
    pins: (attrs: Record<string, unknown>) => PinDef[];
    draw: (ctx: DrawContext) => string;
    /** Pins joined inside the part, such as the two legs on one side of a button. */
    bridges?: [string, string][];
}

export const PITCH = 9.6;

export const r2 = (n: number) => Math.round(n * 100) / 100;

export function esc(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const str = (value: unknown, fallback: string) => (typeof value === 'string' && value !== '' ? value : fallback);

// ---------------------------------------------------------------------------
// Raspberry Pi header
// ---------------------------------------------------------------------------

export type HeaderKind = 'gpio' | 'ground' | '3v3' | '5v' | 'id';

export interface HeaderPinInfo {
    physical: number;
    /** Canonical pin name in a diagram: GPIO17, GND.1, 3V3.1, 5V.1, ID_SD. */
    name: string;
    bcm: number | null;
    kind: HeaderKind;
    /** What the pin also does, such as "I2C SDA". */
    alt: string;
}

const BCM_AT: Record<number, number> = {
    3: 2, 5: 3, 7: 4, 8: 14, 10: 15, 11: 17, 12: 18, 13: 27, 15: 22, 16: 23, 18: 24, 19: 10, 21: 9, 22: 25,
    23: 11, 24: 8, 26: 7, 29: 5, 31: 6, 32: 12, 33: 13, 35: 19, 36: 16, 37: 26, 38: 20, 40: 21,
};
const ALT: Record<number, string> = {
    2: 'I2C SDA', 3: 'I2C SCL', 4: '1-Wire', 14: 'UART TX', 15: 'UART RX', 18: 'PWM0', 12: 'PWM0', 13: 'PWM1',
    19: 'PWM1', 10: 'SPI MOSI', 9: 'SPI MISO', 11: 'SPI SCLK', 8: 'SPI CE0', 7: 'SPI CE1',
};
const GROUNDS = [6, 9, 14, 20, 25, 30, 34, 39];

export const PI_HEADER: HeaderPinInfo[] = Array.from({ length: 40 }, (_, i) => {
    const physical = i + 1;
    const bcm = BCM_AT[physical] ?? null;
    if (bcm !== null) return { physical, name: `GPIO${bcm}`, bcm, kind: 'gpio', alt: ALT[bcm] ?? '' };
    if (GROUNDS.includes(physical)) {
        return { physical, name: `GND.${GROUNDS.indexOf(physical) + 1}`, bcm: null, kind: 'ground', alt: 'Ground' };
    }
    if (physical === 1 || physical === 17) {
        return { physical, name: `3V3.${physical === 1 ? 1 : 2}`, bcm: null, kind: '3v3', alt: '3.3 V power' };
    }
    if (physical === 2 || physical === 4) {
        return { physical, name: `5V.${physical === 2 ? 1 : 2}`, bcm: null, kind: '5v', alt: '5 V power' };
    }
    return { physical, name: physical === 27 ? 'ID_SD' : 'ID_SC', bcm: null, kind: 'id', alt: 'HAT EEPROM' };
});

const NAMED: Record<string, number> = {
    GND: 6, '3V3': 1, '3.3V': 1, '5V': 2, SDA: 3, SCL: 5, TXD: 8, RXD: 10, MOSI: 19, MISO: 21, SCLK: 23, CE0: 24,
    CE1: 26, ID_SD: 27, ID_SC: 28,
};

/** The physical pin for a Pi pin name: `11`, `GPIO17`, `BCM17`, `GND`, `GND.3`, `3V3`, `5V.2`, `SDA`. */
export function piPhysical(name: string): number | null {
    const upper = name.trim().toUpperCase();
    if (/^\d+$/.test(upper)) {
        const n = Number(upper);
        return n >= 1 && n <= 40 ? n : null;
    }
    const gpio = /^(?:GPIO|BCM|GP)(\d+)$/.exec(upper);
    if (gpio) return PI_HEADER.find((p) => p.bcm === Number(gpio[1]))?.physical ?? null;
    const indexed = /^(GND|3V3|5V)\.(\d+)$/.exec(upper);
    if (indexed) return PI_HEADER.find((p) => p.name === `${indexed[1]}.${Number(indexed[2])}`)?.physical ?? null;
    return NAMED[upper] ?? null;
}

// Header geometry, the same on every 40-pin board: pin 1 is 8.37 mm from the
// left edge. Odd pins are the inner row, even pins the row at the board edge.
const HEADER_X = 31.6;
const ROW_EDGE = 8.4;
const ROW_INNER = 18;

export function headerPoint(physical: number) {
    const col = Math.floor((physical - 1) / 2);
    return { x: HEADER_X + col * PITCH, y: physical % 2 === 1 ? ROW_INNER : ROW_EDGE };
}

const PI_MODELS: Record<string, { w: number; h: number; name: string; chip: string }> = {
    '4': { w: 321.3, h: 211.7, name: 'Raspberry Pi 4 Model B', chip: 'BCM2711' },
    '5': { w: 321.3, h: 211.7, name: 'Raspberry Pi 5', chip: 'BCM2712' },
    '3': { w: 321.3, h: 211.7, name: 'Raspberry Pi 3 Model B+', chip: 'BCM2837' },
    zero: { w: 245.7, h: 113.4, name: 'Raspberry Pi Zero 2 W', chip: 'RP3A0' },
};

export function piModel(attrs: Record<string, unknown>) {
    const key = str(attrs.model, '4').toLowerCase().replace(/^pi\s*/, '').replace(/\s+.*$/, '');
    return PI_MODELS[key] ?? PI_MODELS['4'];
}

function drawPi({ attrs, uid }: DrawContext): string {
    const m = piModel(attrs);
    const { w, h } = m;
    const zero = m.w < 300;
    const hole = (x: number, y: number) =>
        `<circle cx="${x}" cy="${y}" r="9" fill="#d9b55a"/><circle cx="${x}" cy="${y}" r="5.4" fill="#0f1d16"/>`;
    const holes = zero
        ? [hole(13.2, 13.2), hole(w - 13.2, 13.2), hole(13.2, h - 13.2), hole(w - 13.2, h - 13.2)]
        : [hole(13.2, 13.2), hole(232.4, 13.2), hole(13.2, h - 13.2), hole(232.4, h - 13.2)];
    const traces = `<path d="M 60 ${h * 0.45} h 40 l 14 14 h 50 M 70 ${h * 0.62} h 30 l 10 -10 h 60 M 150 ${h * 0.3} v 20 l 10 10 h 40" stroke="#2f8f5a" stroke-width="2" fill="none" opacity=".55"/>`;

    let parts = '';
    if (zero) {
        parts += `<rect x="92" y="44" width="46" height="46" rx="3" fill="url(#${uid}-chip)" stroke="#8d939a"/>`;
        parts += `<text x="115" y="70" text-anchor="middle" class="dg-chip">${m.chip}</text>`;
        parts += `<rect x="-6" y="40" width="34" height="38" rx="3" fill="#c7ccd1" stroke="#8d939a"/>`;
        parts += `<rect x="30" y="${h - 14}" width="40" height="18" rx="3" fill="#c7ccd1" stroke="#8d939a"/>`;
        parts += [158, 196]
            .map((x) => `<rect x="${x}" y="${h - 12}" width="26" height="15" rx="2" fill="#c7ccd1" stroke="#8d939a"/>`)
            .join('');
        parts += `<rect x="${w - 16}" y="36" width="14" height="44" rx="2" fill="#efe9da" stroke="#b8b09a"/>`;
    } else {
        parts += `<rect x="82" y="94" width="56" height="56" rx="3" fill="url(#${uid}-chip)" stroke="#8d939a"/>`;
        parts += `<text x="110" y="125" text-anchor="middle" class="dg-chip">${m.chip}</text>`;
        parts += `<rect x="152" y="100" width="44" height="40" rx="2" fill="#16181b"/>`;
        // USB and Ethernet on the right edge. The Pi 5 swaps them.
        const ethTop = m.chip === 'BCM2712';
        const usb = (y: number) =>
            `<rect x="258" y="${y}" width="72" height="50" rx="3" fill="#c7ccd1" stroke="#8d939a"/><rect x="270" y="${y + 9}" width="54" height="11" rx="1" fill="${y >= 78 && !ethTop ? '#2a5bd7' : '#1a1a1a'}"/><rect x="270" y="${y + 30}" width="54" height="11" rx="1" fill="${y >= 78 && !ethTop ? '#2a5bd7' : '#1a1a1a'}"/>`;
        const eth = (y: number) =>
            `<rect x="252" y="${y}" width="78" height="60" rx="3" fill="#c7ccd1" stroke="#8d939a"/><rect x="270" y="${y + 14}" width="48" height="32" rx="2" fill="#2a2d31"/>`;
        parts += ethTop ? eth(10) + usb(80) + usb(148) : usb(10) + usb(78) + eth(144);
        // Power, HDMI, audio on the bottom edge.
        parts += `<rect x="28" y="${h - 14}" width="34" height="20" rx="4" fill="#c7ccd1" stroke="#8d939a"/>`;
        parts += [86, 136]
            .map((x) => `<rect x="${x}" y="${h - 13}" width="26" height="17" rx="2" fill="#c7ccd1" stroke="#8d939a"/>`)
            .join('');
        parts += `<rect x="186" y="${h - 22}" width="26" height="26" rx="3" fill="#1d1f22"/><circle cx="199" cy="${h - 9}" r="5" fill="#0b0c0d"/>`;
    }

    // Header: black shroud, gold pins, square pad on pin 1.
    const x0 = HEADER_X - 6;
    const x1 = HEADER_X + 19 * PITCH + 6;
    let header = `<rect x="${x0}" y="2.6" width="${x1 - x0}" height="21.2" rx="1.5" fill="#1a1b1e"/>`;
    for (let p = 1; p <= 40; p++) {
        const { x, y } = headerPoint(p);
        header +=
            p === 1
                ? `<rect x="${r2(x - 3)}" y="${r2(y - 3)}" width="6" height="6" fill="#d9b55a" stroke="#8a6a1f" stroke-width=".8"/>`
                : `<circle cx="${r2(x)}" cy="${r2(y)}" r="2.8" fill="#d9b55a"/>`;
    }
    const label = `<text x="${zero ? 70 : 24}" y="${h - (zero ? 24 : 28)}" class="dg-silk">${esc(m.name)}</text>`;

    return `<rect width="${w}" height="${h}" rx="11" fill="url(#${uid}-pcb)" stroke="#0c4a2a" stroke-width="1.2"/>${traces}${holes.join('')}${parts}${header}${label}`;
}

const piPart: PartDef = {
    title: 'Raspberry Pi',
    role: 'board',
    size: (attrs) => {
        const { w, h } = piModel(attrs);
        return { w, h };
    },
    pins: () =>
        PI_HEADER.map((p) => ({
            name: p.name,
            ...headerPoint(p.physical),
            title: `Pin ${p.physical} · ${p.bcm !== null ? `GPIO ${p.bcm}` : p.name.replace(/\.\d+$/, '')}${p.alt && p.kind === 'gpio' ? ` · ${p.alt}` : ''}`,
        })),
    draw: drawPi,
};

// ---------------------------------------------------------------------------
// Breadboards
// ---------------------------------------------------------------------------

export interface BreadboardGeometry {
    cols: number;
    rails: boolean;
    w: number;
    h: number;
    colX: (col: number) => number;
    rowY: Record<string, number>;
    /** Rail holes: number of holes per rail row. */
    railHoles: number;
    railX: (n: number) => number;
}

const BB_ROWS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];

function breadboardGeometry(cols: number, rails: boolean): BreadboardGeometry {
    const x0 = 19.2;
    const top = rails ? 38.4 : 14.4;
    const rowY: Record<string, number> = {};
    BB_ROWS.forEach((row, i) => (rowY[row] = top + i * PITCH + (i >= 5 ? PITCH * 2 : 0)));
    if (rails) {
        rowY.tp = 9.6;
        rowY.tn = 19.2;
        rowY.bp = rowY.j + PITCH * 2;
        rowY.bn = rowY.bp + PITCH;
    }
    const h = (rails ? rowY.bn : rowY.j) + 14.4;
    const railHoles = Math.floor(cols / 6) * 5;
    // Rail holes come in groups of 5, with a gap of one hole between groups.
    const railOffset = Math.floor((cols - (railHoles / 5) * 6 + 1) / 2);
    return {
        cols,
        rails,
        w: x0 * 2 + (cols - 1) * PITCH,
        h,
        colX: (col) => x0 + (col - 1) * PITCH,
        rowY,
        railHoles,
        railX: (n) => x0 + (railOffset + Math.floor((n - 1) / 5) * 6 + ((n - 1) % 5)) * PITCH,
    };
}

export const BREADBOARDS: Record<string, BreadboardGeometry> = {
    'wokwi-breadboard-half': breadboardGeometry(30, true),
    'wokwi-breadboard': breadboardGeometry(63, true),
    'wokwi-breadboard-mini': breadboardGeometry(17, false),
};

/** A breadboard hole name, such as `10t.a` or `tp.3`, and the strip it joins. */
export function breadboardHole(type: string, name: string): { x: number; y: number; strip: string } | null {
    const g = BREADBOARDS[type];
    if (!g) return null;
    const rail = /^(tp|tn|bp|bn)\.(\d+)$/.exec(name);
    if (rail) {
        const n = Number(rail[2]);
        if (!g.rails || n < 1 || n > g.railHoles) return null;
        return { x: g.railX(n), y: g.rowY[rail[1]], strip: rail[1] };
    }
    const hole = /^(\d+)([tb])\.([a-j])$/.exec(name);
    if (!hole) return null;
    const col = Number(hole[1]);
    const half = hole[2];
    const row = hole[3];
    if (col < 1 || col > g.cols) return null;
    if ((half === 't') !== BB_ROWS.indexOf(row) < 5) return null;
    return { x: g.colX(col), y: g.rowY[row], strip: `${col}${half}` };
}

function breadboardPins(type: string): PinDef[] {
    const g = BREADBOARDS[type];
    const pins: PinDef[] = [];
    for (let col = 1; col <= g.cols; col++) {
        BB_ROWS.forEach((row, i) => {
            const name = `${col}${i < 5 ? 't' : 'b'}.${row}`;
            pins.push({ name, x: g.colX(col), y: g.rowY[row], title: `Row ${row}, column ${col}` });
        });
    }
    if (g.rails) {
        const railTitle: Record<string, string> = {
            tp: 'Top + rail',
            tn: 'Top − rail',
            bp: 'Bottom + rail',
            bn: 'Bottom − rail',
        };
        for (const rail of ['tp', 'tn', 'bp', 'bn']) {
            for (let n = 1; n <= g.railHoles; n++) {
                pins.push({ name: `${rail}.${n}`, x: g.railX(n), y: g.rowY[rail], title: railTitle[rail] });
            }
        }
    }
    return pins;
}

function drawBreadboard(type: string): string {
    const g = BREADBOARDS[type];
    const hole = (x: number, y: number) =>
        `<rect x="${r2(x - 2.6)}" y="${r2(y - 2.6)}" width="5.2" height="5.2" rx="1" fill="#6f6a60"/>`;
    let out = `<rect width="${r2(g.w)}" height="${r2(g.h)}" rx="5" fill="#f2eee4" stroke="#cfc8b6"/>`;
    const channelY = (g.rowY.e + g.rowY.f) / 2;
    out += `<rect x="4" y="${r2(channelY - 4)}" width="${r2(g.w - 8)}" height="8" rx="2" fill="#ddd6c4"/>`;
    for (let col = 1; col <= g.cols; col++) {
        for (const row of BB_ROWS) out += hole(g.colX(col), g.rowY[row]);
        if (col === 1 || col % 5 === 0) {
            out += `<text x="${r2(g.colX(col))}" y="${r2(g.rowY.a - 6)}" text-anchor="middle" class="dg-bbnum">${col}</text>`;
            out += `<text x="${r2(g.colX(col))}" y="${r2(g.rowY.j + 10.5)}" text-anchor="middle" class="dg-bbnum">${col}</text>`;
        }
    }
    for (const row of BB_ROWS) {
        out += `<text x="8" y="${r2(g.rowY[row] + 2.5)}" text-anchor="middle" class="dg-bbnum">${row}</text>`;
        out += `<text x="${r2(g.w - 8)}" y="${r2(g.rowY[row] + 2.5)}" text-anchor="middle" class="dg-bbnum">${row}</text>`;
    }
    if (g.rails) {
        const line = (y: number, color: string) =>
            `<line x1="10" x2="${r2(g.w - 10)}" y1="${r2(y)}" y2="${r2(y)}" stroke="${color}" stroke-width="1.4"/>`;
        out += line(g.rowY.tp - 6, '#d1453b') + line(g.rowY.tn + 6, '#3b6fd1');
        out += line(g.rowY.bp - 6, '#d1453b') + line(g.rowY.bn + 6, '#3b6fd1');
        for (const rail of ['tp', 'tn', 'bp', 'bn']) {
            for (let n = 1; n <= g.railHoles; n++) out += hole(g.railX(n), g.rowY[rail]);
            const sign = rail.endsWith('p') ? '+' : '−';
            const color = rail.endsWith('p') ? '#c0392b' : '#2d5fbf';
            out += `<text x="7" y="${r2(g.rowY[rail] + 3.5)}" text-anchor="middle" class="dg-rail" fill="${color}">${sign}</text>`;
            out += `<text x="${r2(g.w - 7)}" y="${r2(g.rowY[rail] + 3.5)}" text-anchor="middle" class="dg-rail" fill="${color}">${sign}</text>`;
        }
    }
    return out;
}

const breadboard = (type: string, title: string): PartDef => ({
    title,
    role: 'breadboard',
    size: () => ({ w: BREADBOARDS[type].w, h: BREADBOARDS[type].h }),
    pins: () => breadboardPins(type),
    draw: () => drawBreadboard(type),
});

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

const LED_COLORS: Record<string, [string, string]> = {
    red: ['#ff3b2f', '#7d1d17'],
    green: ['#35e06a', '#155c2b'],
    yellow: ['#ffe03a', '#7a6a12'],
    blue: ['#3a8bff', '#173a7a'],
    white: ['#ffffff', '#8c8f94'],
    orange: ['#ff8a1f', '#7a3d0b'],
    purple: ['#b05cff', '#4a1d7a'],
};

function drawLed({ attrs, state, uid }: DrawContext): string {
    const [lit, dark] = LED_COLORS[str(attrs.color, 'red').toLowerCase()] ?? LED_COLORS.red;
    const on = Boolean(state.on);
    // The long leg is plus (the anode), the short leg minus (the cathode). Mark both, so the drawing shows which way round it goes.
    const [a, c] = attrs.flip ? [15, 25] : [25, 15];
    const side = (x: number) => (x > 20 ? x + 8 : x - 8);
    return `
<path d="M ${a} 34 L ${a} 37 L ${a + (a > 20 ? 2 : -2)} 38.5 L ${a} 40 L ${a} 42" stroke="#a7adb4" stroke-width="2" fill="none"/>
<path d="M ${c} 34 L ${c} 42" stroke="#a7adb4" stroke-width="2" fill="none"/>
<path d="M ${c > 20 ? 31.5 : 8.5} 28 L ${c > 20 ? 31.5 : 8.5} 34.5" stroke="#00000066" stroke-width="1.4"/>
<text x="${side(a)}" y="44" text-anchor="middle" class="dg-polarity" fill="#d22f2f">+</text>
<text x="${side(c)}" y="44" text-anchor="middle" class="dg-polarity" fill="#2a5bd7">−</text>
${on ? `<circle cx="20" cy="17" r="22" fill="${lit}" opacity=".55" filter="url(#${uid}-glow)"/>` : ''}
<rect x="6.5" y="28" width="27" height="6.5" rx="1.5" fill="${on ? lit : dark}" opacity=".95"/>
<path d="M 8.5 29 L 8.5 12 A 11.5 11.5 0 0 1 31.5 12 L 31.5 29 Z" fill="${on ? lit : dark}" opacity="${on ? 1 : 0.92}"/>
<path d="M 12 26 L 12 13 A 8 8 0 0 1 18 5.5" stroke="#fff" stroke-opacity="${on ? 0.8 : 0.35}" stroke-width="2.2" fill="none" stroke-linecap="round"/>
${on ? `<circle cx="20" cy="14" r="5" fill="#fff" opacity=".7"/>` : ''}`;
}

const BAND = ['#1b1b1b', '#7a4a21', '#d22f2f', '#f08a24', '#f2d12b', '#2f9e44', '#2a5bd7', '#8a4fd6', '#8a8f96', '#f5f5f5'];

/** Ohms from a resistor value such as "330", "4.7k", "10k", "1M". */
export function ohms(value: unknown): number {
    const m = /^\s*([\d.]+)\s*([kKmM]?)/.exec(String(value ?? '220'));
    if (!m) return 220;
    const n = Number(m[1]) * (m[2].toLowerCase() === 'k' ? 1e3 : m[2] === 'M' || m[2] === 'm' ? 1e6 : 1);
    return Number.isFinite(n) && n > 0 ? n : 220;
}

export function formatOhms(n: number): string {
    if (n >= 1e6) return `${r2(n / 1e6)} MΩ`;
    if (n >= 1e3) return `${r2(n / 1e3)} kΩ`;
    return `${r2(n)} Ω`;
}

function bands(n: number): string[] {
    const exp = Math.max(0, Math.floor(Math.log10(n)) - 1);
    const digits = String(Math.round(n / 10 ** exp)).padStart(2, '0');
    return [BAND[Number(digits[0])], BAND[Number(digits[1])], BAND[Math.min(exp, 9)], '#c9a227'];
}

function drawResistor({ attrs }: DrawContext): string {
    const b = bands(ohms(attrs.value));
    return `
<line x1="0" y1="5.65" x2="58.8" y2="5.65" stroke="#a7adb4" stroke-width="1.8"/>
<rect x="15" y="1" width="29" height="9.3" rx="4.2" fill="#d8c39a" stroke="#b59f72" stroke-width=".6"/>
${b.map((c, i) => `<rect x="${19 + i * 5.2 + (i === 3 ? 3 : 0)}" y="1.2" width="2.6" height="8.9" fill="${c}"/>`).join('')}`;
}

const BUTTON_CAPS: Record<string, string> = {
    red: '#d6332a',
    green: '#2f9e44',
    blue: '#2a5bd7',
    yellow: '#f2c12b',
    black: '#2a2a2a',
    white: '#e9e9e9',
};

function drawButton({ attrs, state }: DrawContext): string {
    const cap = BUTTON_CAPS[str(attrs.color, 'red').toLowerCase()] ?? BUTTON_CAPS.red;
    const pressed = Boolean(state.on);
    return `
${[13, 32].map((y) => `<line x1="0" y1="${y}" x2="12" y2="${y}" stroke="#a7adb4" stroke-width="2.4"/><line x1="55" y1="${y}" x2="67" y2="${y}" stroke="#a7adb4" stroke-width="2.4"/>`).join('')}
<rect x="11" y="0.5" width="45" height="44.4" rx="3" fill="#3b3d42" stroke="#1d1e21"/>
${[[15, 4.5], [52, 4.5], [15, 41], [52, 41]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2" fill="#1d1e21"/>`).join('')}
<circle cx="33.5" cy="22.7" r="${pressed ? 12.5 : 14}" fill="#1d1e21"/>
<circle cx="33.5" cy="22.7" r="${pressed ? 10.5 : 12}" fill="${cap}" opacity="${pressed ? 0.7 : 1}"/>
<circle cx="30" cy="19" r="${pressed ? 3 : 4}" fill="#fff" opacity=".25"/>`;
}

function drawBuzzer({ state }: DrawContext): string {
    const on = Boolean(state.on);
    const rings = on
        ? [0, 1, 2]
              .map(
                  (i) =>
                      `<circle cx="32" cy="32" r="31" fill="none" stroke="#f2cf2b" stroke-width="2" class="dg-buzz" style="animation-delay:${i * 0.33}s"/>`,
              )
              .join('')
        : '';
    return `
<line x1="27" y1="60" x2="27" y2="84" stroke="#a7adb4" stroke-width="2"/>
<line x1="37" y1="60" x2="37" y2="84" stroke="#a7adb4" stroke-width="2"/>
${rings}
<circle cx="32" cy="32" r="31" fill="#1c1d20" stroke="#000"/>
<circle cx="32" cy="32" r="21" fill="none" stroke="#2f3136" stroke-width="2"/>
<circle cx="32" cy="32" r="5" fill="#09090a"/>
<text x="14" y="16" class="dg-plus">+</text>`;
}

function drawPir({ state }: DrawContext): string {
    const on = Boolean(state.on);
    return `
${[36.2, 45.9, 55.6].map((x) => `<line x1="${x}" y1="78" x2="${x}" y2="92" stroke="#a7adb4" stroke-width="2"/>`).join('')}
<rect x="0.5" y="0.5" width="89.7" height="79" rx="4" fill="#1d6a3a" stroke="#124a27"/>
<circle cx="45.3" cy="40" r="34" fill="#f4f3ee" stroke="#cfcdc2"/>
${[10, 20, 28].map((r) => `<circle cx="45.3" cy="40" r="${r}" fill="none" stroke="#dcdad0" stroke-width="1.4"/>`).join('')}
<path d="M 11.3 40 H 79.3 M 45.3 6 V 74" stroke="#dcdad0" stroke-width="1.2"/>
${on ? `<circle cx="79" cy="10" r="6" fill="#38bdf8" opacity=".9"/>` : `<circle cx="79" cy="10" r="4" fill="#1e3a4a"/>`}
<text x="36.2" y="77" text-anchor="middle" class="dg-pin">VCC</text>
<text x="45.9" y="77" text-anchor="middle" class="dg-pin">OUT</text>
<text x="55.6" y="77" text-anchor="middle" class="dg-pin">GND</text>`;
}

function drawServo({ state }: DrawContext): string {
    const angle = typeof state.angle === 'number' ? state.angle : 90;
    const rot = angle - 90;
    return `
<path d="M 0 50 C 20 50 22 52 42 52" stroke="#6b3e1e" stroke-width="3" fill="none"/>
<path d="M 0 59.5 C 20 59.5 22 60 42 60" stroke="#d1342b" stroke-width="3" fill="none"/>
<path d="M 0 69 C 20 69 22 68 42 68" stroke="#f08a24" stroke-width="3" fill="none"/>
<rect x="40" y="22" width="112" height="76" rx="4" fill="#2a5bd7" stroke="#1a3f8f"/>
<rect x="30" y="44" width="132" height="32" rx="4" fill="#2a5bd7" stroke="#1a3f8f"/>
<circle cx="36" cy="60" r="4" fill="#0e1f4a"/><circle cx="156" cy="60" r="4" fill="#0e1f4a"/>
<text x="80" y="90" text-anchor="middle" class="dg-label-on-dark">SG90</text>
<g transform="rotate(${r2(rot)} 118 60)">
<path d="M 118 46 L 160 54 Q 166 60 160 66 L 118 74 Z" fill="#f4f4f2" stroke="#bdbdb6"/>
<circle cx="118" cy="60" r="16" fill="#f4f4f2" stroke="#bdbdb6"/>
${[134, 142, 150].map((x) => `<circle cx="${x}" cy="60" r="1.6" fill="#bdbdb6"/>`).join('')}
</g>
<circle cx="118" cy="60" r="5" fill="#d6d6d0"/>`;
}

function drawRelay({ state, uid }: DrawContext): string {
    const on = Boolean(state.on);
    return `
<rect x="0.5" y="0.5" width="141" height="71" rx="4" fill="#1f4fa8" stroke="#163a7d"/>
${['VCC', 'GND', 'IN'].map((name, i) => `<rect x="2" y="${r2(16.2 + i * PITCH)}" width="7" height="7.6" fill="#d9b55a"/><text x="13" y="${r2(22.6 + i * PITCH)}" class="dg-pin-dark">${name}</text>`).join('')}
<rect x="40" y="10" width="58" height="50" rx="2" fill="#2a64d8" stroke="#163a7d"/>
<text x="69" y="33" text-anchor="middle" class="dg-label-on-dark">SRD-05VDC</text>
<text x="69" y="45" text-anchor="middle" class="dg-label-small">10A 250VAC</text>
<rect x="106" y="8" width="30" height="56" rx="2" fill="#2a8a52"/>
${[20, 36, 52].map((y) => `<circle cx="121" cy="${y}" r="5.5" fill="#c8ccd0" stroke="#7d8388"/><line x1="117" y1="${y}" x2="125" y2="${y}" stroke="#7d8388" stroke-width="1.4"/>`).join('')}
${on ? `<circle cx="26" cy="60" r="8" fill="#ff3a2a" opacity=".75" filter="url(#${uid}-glow)"/>` : ''}
<rect x="21" y="56" width="10" height="7" rx="1.5" fill="${on ? '#ff5a46' : '#5a1f1b'}"/>`;
}

function drawDisplay({ attrs, state }: DrawContext): string {
    const text = (typeof state.text === 'string' ? state.text : str(attrs.text, '')).split('\n').slice(0, 4);
    return `
<rect x="0.5" y="0.5" width="104" height="104" rx="6" fill="#1f4fa8" stroke="#163a7d"/>
${['GND', 'VCC', 'SCL', 'SDA'].map((name, i) => `<circle cx="${r2(37.6 + i * PITCH)}" cy="6" r="3" fill="#d9b55a"/><text x="${r2(37.6 + i * PITCH)}" y="17" text-anchor="middle" class="dg-pin-dark">${name}</text>`).join('')}
<rect x="6" y="22" width="93" height="66" rx="2" fill="#0a0c10" stroke="#2b2f36"/>
<rect x="10" y="28" width="85" height="50" fill="#05070a"/>
${text.map((line, i) => `<text x="13" y="${40 + i * 11}" class="dg-oled">${esc(line.slice(0, 14))}</text>`).join('')}`;
}

function drawBme280(): string {
    return `
<rect x="0.5" y="0.5" width="52" height="44" rx="4" fill="#5b2a86" stroke="#3d1b5c"/>
${['VCC', 'GND', 'SCL', 'SDA'].map((name, i) => `<circle cx="${r2(12 + i * PITCH)}" cy="6" r="3" fill="#d9b55a"/><text x="${r2(12 + i * PITCH)}" y="16" text-anchor="middle" class="dg-pin-dark">${name}</text>`).join('')}
<rect x="18" y="22" width="17" height="15" rx="1.5" fill="#c7ccd1" stroke="#8d939a"/>
<circle cx="31" cy="26" r="1.5" fill="#5b5f66"/>
<text x="26.5" y="44" text-anchor="middle" class="dg-label-small">BME280</text>`;
}

function drawDs18b20(): string {
    return `
${[5.4, 15, 24.6].map((x) => `<line x1="${x}" y1="26" x2="${x}" y2="48" stroke="#a7adb4" stroke-width="2"/>`).join('')}
<path d="M 1 28 L 1 12 A 14 14 0 0 1 29 12 L 29 28 Z" fill="#1c1d20"/>
<text x="15" y="18" text-anchor="middle" class="dg-label-small">18B20</text>`;
}

function drawLdr(): string {
    return `
<rect x="40" y="4" width="128" height="54" rx="4" fill="#1f4fa8" stroke="#163a7d"/>
<line x1="0" y1="30" x2="40" y2="30" stroke="#a7adb4" stroke-width="2"/>
<line x1="0" y1="38" x2="40" y2="38" stroke="#a7adb4" stroke-width="2"/>
<circle cx="14" cy="34" r="13" fill="#f2e6c8" stroke="#c9b98f"/>
<path d="M 6 30 h 4 v 8 h 4 v -8 h 4 v 8 h 4" stroke="#b5492b" stroke-width="1.6" fill="none"/>
<rect x="66" y="16" width="22" height="22" rx="2" fill="#2a64d8" stroke="#163a7d"/><circle cx="77" cy="27" r="6" fill="#e9e3d0"/>
${['VCC', 'GND', 'DO', 'AO'].map((name, i) => `<rect x="162" y="${[12.5, 22.5, 32.3, 42][i]}" width="12" height="7" fill="#d9b55a"/><text x="158" y="${[18.5, 28.5, 38.3, 48][i]}" text-anchor="end" class="dg-pin-dark">${name}</text>`).join('')}`;
}

const fixed = (w: number, h: number) => () => ({ w, h });
const pinsOf = (pins: PinDef[]) => () => pins;

export const PARTS: Record<string, PartDef> = {
    'board-raspberry-pi': piPart,
    'wokwi-breadboard-half': breadboard('wokwi-breadboard-half', 'Half breadboard'),
    'wokwi-breadboard': breadboard('wokwi-breadboard', 'Breadboard'),
    'wokwi-breadboard-mini': breadboard('wokwi-breadboard-mini', 'Mini breadboard'),
    'wokwi-led': {
        title: 'LED',
        role: 'part',
        size: fixed(40, 50),
        pins: (attrs) =>
            attrs.flip
                ? [
                      { name: 'A', x: 15, y: 42, title: 'Anode (+), the long leg' },
                      { name: 'C', x: 25, y: 42, title: 'Cathode (−), the short leg' },
                  ]
                : [
                      { name: 'A', x: 25, y: 42, title: 'Anode (+), the long leg' },
                      { name: 'C', x: 15, y: 42, title: 'Cathode (−), the short leg' },
                  ],
        draw: drawLed,
    },
    'wokwi-resistor': {
        title: 'Resistor',
        role: 'part',
        size: fixed(59.13, 11.34),
        pins: pinsOf([
            { name: '1', x: 0, y: 5.65 },
            { name: '2', x: 58.8, y: 5.65 },
        ]),
        draw: drawResistor,
    },
    'wokwi-pushbutton': {
        title: 'Push button',
        role: 'part',
        size: fixed(67.28, 45.35),
        pins: pinsOf([
            { name: '1.l', x: 0, y: 13 },
            { name: '2.l', x: 0, y: 32 },
            { name: '1.r', x: 67, y: 13 },
            { name: '2.r', x: 67, y: 32 },
        ]),
        bridges: [
            ['1.l', '1.r'],
            ['2.l', '2.r'],
        ],
        draw: drawButton,
    },
    'wokwi-buzzer': {
        title: 'Buzzer',
        role: 'part',
        size: fixed(64.25, 75.59),
        pins: pinsOf([
            { name: '1', x: 27, y: 84, title: 'Pin 1 (−)' },
            { name: '2', x: 37, y: 84, title: 'Pin 2 (+)' },
        ]),
        draw: drawBuzzer,
    },
    'wokwi-pir-motion-sensor': {
        title: 'PIR motion sensor',
        role: 'part',
        size: fixed(90.7, 92.4),
        pins: pinsOf([
            { name: 'VCC', x: 36.18, y: 92 },
            { name: 'OUT', x: 45.92, y: 92 },
            { name: 'GND', x: 55.64, y: 92 },
        ]),
        draw: drawPir,
    },
    'wokwi-servo': {
        title: 'Servo',
        role: 'part',
        size: fixed(170.08, 119.55),
        pins: pinsOf([
            { name: 'GND', x: 0, y: 50, title: 'GND (brown)' },
            { name: 'V+', x: 0, y: 59.5, title: 'V+ (red)' },
            { name: 'PWM', x: 0, y: 69, title: 'PWM signal (orange)' },
        ]),
        draw: drawServo,
    },
    'wokwi-relay-module': {
        title: 'Relay module',
        role: 'part',
        size: fixed(142, 72),
        pins: pinsOf([
            { name: 'VCC', x: 0, y: 20 },
            { name: 'GND', x: 0, y: 29.6 },
            { name: 'IN', x: 0, y: 39.2 },
            { name: 'NO', x: 142, y: 20, title: 'Normally open' },
            { name: 'COM', x: 142, y: 36, title: 'Common' },
            { name: 'NC', x: 142, y: 52, title: 'Normally closed' },
        ]),
        draw: drawRelay,
    },
    'board-ssd1306': {
        title: 'OLED display (SSD1306)',
        role: 'part',
        size: fixed(105, 105),
        pins: pinsOf(['GND', 'VCC', 'SCL', 'SDA'].map((name, i) => ({ name, x: r2(37.6 + i * PITCH), y: 6 }))),
        draw: drawDisplay,
    },
    'board-bme280': {
        title: 'BME280 sensor',
        role: 'part',
        size: fixed(53, 45),
        pins: pinsOf(['VCC', 'GND', 'SCL', 'SDA'].map((name, i) => ({ name, x: r2(12 + i * PITCH), y: 6 }))),
        draw: drawBme280,
    },
    'board-ds18b20': {
        title: 'DS18B20 temperature sensor',
        role: 'part',
        size: fixed(30, 50),
        pins: pinsOf([
            { name: 'GND', x: 5.4, y: 48 },
            { name: 'DQ', x: 15, y: 48, title: 'Data (1-Wire)' },
            { name: 'VCC', x: 24.6, y: 48 },
        ]),
        draw: drawDs18b20,
    },
    'wokwi-photoresistor-sensor': {
        title: 'Light sensor module',
        role: 'part',
        size: fixed(174, 61.5),
        pins: pinsOf([
            { name: 'VCC', x: 172, y: 16 },
            { name: 'GND', x: 172, y: 26 },
            { name: 'DO', x: 172, y: 35.8, title: 'Digital out: LOW in light, HIGH in the dark' },
            { name: 'AO', x: 172, y: 45.5, title: 'Analog out. The Pi has no analog input' },
        ]),
        draw: drawLdr,
    },
};

/** Parts the wiring editor offers, in palette order. */
export const PALETTE = [
    'wokwi-led',
    'wokwi-resistor',
    'wokwi-pushbutton',
    'wokwi-buzzer',
    'wokwi-relay-module',
    'wokwi-pir-motion-sensor',
    'wokwi-photoresistor-sensor',
    'wokwi-servo',
    'board-ssd1306',
    'board-bme280',
    'board-ds18b20',
    'wokwi-breadboard-half',
    'wokwi-breadboard-mini',
    'board-raspberry-pi',
];

const UNKNOWN: PartDef = {
    title: 'Unknown part',
    role: 'part',
    size: fixed(80, 50),
    pins: () => [],
    draw: () =>
        `<rect x=".5" y=".5" width="79" height="49" rx="5" fill="#2a2d31" stroke="#9aa0a6" stroke-dasharray="4 3"/>`,
};

export function partDef(type: string): PartDef {
    return PARTS[type] ?? UNKNOWN;
}

/** <defs> the part art uses: the board's gradients and the glow. */
export function partDefs(uid: string): string {
    return `
<linearGradient id="${uid}-pcb" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#23854d"/><stop offset="1" stop-color="#196b3c"/></linearGradient>
<linearGradient id="${uid}-chip" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d7dbe0"/><stop offset="1" stop-color="#a9afb6"/></linearGradient>
<filter id="${uid}-glow" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="6"/></filter>
<pattern id="${uid}-mat" width="19.2" height="19.2" patternUnits="userSpaceOnUse"><path d="M 19.2 0 L 0 0 0 19.2" fill="none" stroke="#ffffff" stroke-opacity=".05"/></pattern>`;
}
