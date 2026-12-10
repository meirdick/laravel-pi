/**
 * Draw a diagram as one SVG string: the mat, the parts, then the wires on top.
 *
 * No DOM and no React: the dashboard puts the string in the page, and the
 * site's build writes it into the course pages.
 */
import { type Box, type Diagram, partBox, pinPoint, roundedPath, splitRef, wirePoints } from './diagram.ts';
import { type PartState, esc, partDef, partDefs, r2 } from './diagram-parts.ts';

const WIRE_COLORS: Record<string, string> = {
    black: '#26272b',
    red: '#e0393b',
    green: '#3fbf6a',
    blue: '#3b8fe0',
    yellow: '#f2cf2b',
    orange: '#f08a24',
    purple: '#a970f0',
    violet: '#a970f0',
    white: '#eeeeee',
    gray: '#9aa0a6',
    grey: '#9aa0a6',
    cyan: '#4fd1c5',
    magenta: '#e05ab5',
    brown: '#8f4814',
    gold: '#d9b55a',
    limegreen: '#7ad151',
};

export function wireColor(color: string): string {
    if (color === '') return 'transparent';
    return WIRE_COLORS[color.toLowerCase()] ?? (/^#[0-9a-f]{3,8}$/i.test(color) ? color : '#3fbf6a');
}

export const DIAGRAM_CSS = `
.dg-chip{font:600 7px ui-monospace,monospace;fill:#3b4046}
.dg-silk{font:600 9px ui-sans-serif,system-ui,sans-serif;fill:#e9f5ec;opacity:.85}
.dg-bbnum{font:5px ui-monospace,monospace;fill:#9a9384}
.dg-rail{font:700 9px ui-sans-serif,system-ui,sans-serif}
.dg-plus{font:700 9px ui-sans-serif,system-ui,sans-serif;fill:#ffffff99}
.dg-pin{font:5px ui-monospace,monospace;fill:#ffffffb3}
.dg-pin-dark{font:5.5px ui-monospace,monospace;fill:#ffffffcc}
.dg-label-on-dark{font:600 8px ui-monospace,monospace;fill:#ffffffd9}
.dg-label-small{font:5.5px ui-monospace,monospace;fill:#ffffffb3}
.dg-polarity{font:800 13px ui-sans-serif,system-ui,sans-serif;paint-order:stroke;stroke:#fff;stroke-width:3px;stroke-linejoin:round}
.dg-oled{font:8px ui-monospace,monospace;fill:#7fd3ff}
.dg-name{font:600 9px ui-sans-serif,system-ui,sans-serif;fill:#fff;stroke:#14261dd9;stroke-width:3px;paint-order:stroke;stroke-linejoin:round}
.dg-buzz{transform-box:fill-box;transform-origin:center;animation:dg-buzz 1s ease-out infinite}
@keyframes dg-buzz{from{transform:scale(1);opacity:.9}to{transform:scale(1.6);opacity:0}}
.dg-live{stroke-dasharray:4 10;animation:dg-flow .7s linear infinite}
@keyframes dg-flow{to{stroke-dashoffset:-14}}
@media (prefers-reduced-motion:reduce){.dg-buzz,.dg-live{animation:none}}`;

export interface RenderOptions {
    /** Prefix for ids, unique on the page. */
    uid?: string;
    /** Live state for each part id: LEDs lit, a button pressed, a servo angle. */
    states?: Record<string, PartState>;
    /** Wires with a moving highlight, by index in `connections`. */
    liveWires?: Set<number>;
    /** Show each part's id under it. */
    names?: boolean;
    /** Extra space around the parts. */
    pad?: number;
    /** A title for screen readers. */
    title?: string;
    /** Show only the top of the Pi, with its header. */
    cropBoard?: boolean;
}

/** Keep this much of the Pi below its top edge when cropping: the header and a margin. */
const CROPPED_BOARD_H = 44;

/**
 * The box around every part, with padding. With `cropBoard`, the Pi counts
 * only down to just below its header, so a page shows the wiring, not the
 * whole board.
 */
export function diagramBounds(diagram: Diagram, pad = 24, cropBoard = false): Box {
    const boxes = diagram.parts
        .filter((p) => !p.hide)
        .map((p) => {
            const box = partBox(p);
            return cropBoard && p.type === 'board-raspberry-pi' && !p.rotate
                ? { ...box, h: Math.min(box.h, CROPPED_BOARD_H) }
                : box;
        });
    if (boxes.length === 0) return { x: 0, y: 0, w: 400, h: 300 };
    const x = Math.min(...boxes.map((b) => b.x)) - pad;
    const y = Math.min(...boxes.map((b) => b.y)) - pad;
    const right = Math.max(...boxes.map((b) => b.x + b.w)) + pad;
    const bottom = Math.max(...boxes.map((b) => b.y + b.h)) + pad;
    return { x, y, w: right - x, h: bottom - y };
}

/** One part, placed and rotated. `data-part` lets the dashboard find it. */
export function renderPart(diagram: Diagram, index: number, uid: string, state: PartState = {}): string {
    const part = diagram.parts[index];
    if (part.hide) return '';
    const def = partDef(part.type);
    const { w, h } = def.size(part.attrs);
    const rotate = part.rotate ? ` rotate(${part.rotate} ${r2(w / 2)} ${r2(h / 2)})` : '';
    const unknown =
        def.title === 'Unknown part'
            ? `<text x="40" y="29" text-anchor="middle" class="dg-pin-dark">${esc(part.type.replace(/^(wokwi|board)-/, '').slice(0, 14))}</text>`
            : '';
    return `<g data-part="${esc(part.id)}"><title>${esc(`${part.id}: ${def.title}`)}</title><g transform="translate(${r2(part.left)} ${r2(part.top)})${rotate}">${def.draw({ attrs: part.attrs, state, uid })}${unknown}</g></g>`;
}

/**
 * Each part's name above it, in one layer over the wires. A name that would
 * cover another one moves up a line.
 */
export function renderLabels(diagram: Diagram): string {
    const LINE = 11;
    const placed: { x0: number; x1: number; y: number }[] = [];
    const labels = diagram.parts
        .filter((p) => !p.hide && partDef(p.type).role === 'part' && p.type !== 'wokwi-resistor')
        .map((p) => ({ part: p, box: partBox(p) }))
        .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
    let out = '';
    for (const { part, box } of labels) {
        const x = box.x + box.w / 2;
        const half = (part.id.length * 5.6) / 2 + 3;
        let y = box.y - 5;
        while (placed.some((l) => Math.abs(l.y - y) < LINE && l.x0 < x + half && x - half < l.x1)) y -= LINE;
        placed.push({ x0: x - half, x1: x + half, y });
        out += `<text x="${r2(x)}" y="${r2(y)}" text-anchor="middle" class="dg-name">${esc(part.id)}</text>`;
    }
    return `<g pointer-events="none">${out}</g>`;
}

/** One wire's path, or null when an end is missing. */
export function wirePath(diagram: Diagram, index: number): string | null {
    const [from, to, , route] = diagram.connections[index];
    const a = pinPoint(diagram, from);
    const b = pinPoint(diagram, to);
    if (!a || !b) return null;
    return roundedPath(wirePoints(a, b, route));
}

export function renderWire(diagram: Diagram, index: number, live = false): string {
    const d = wirePath(diagram, index);
    if (!d) return '';
    const [from, to, color] = diagram.connections[index];
    const stroke = wireColor(color);
    if (stroke === 'transparent') return '';
    const ends = [from, to]
        .map((ref) => pinPoint(diagram, ref))
        .map((p) => (p ? `<circle cx="${r2(p.x)}" cy="${r2(p.y)}" r="2.4" fill="${stroke}" stroke="#00000066" stroke-width=".8"/>` : ''))
        .join('');
    const name = `${splitRef(from).join(' ')} to ${splitRef(to).join(' ')}`;
    return `<g data-wire="${index}"><title>${esc(name)}</title><path d="${d}" fill="none" stroke="#00000059" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" transform="translate(1 1.6)"/><path d="${d}" fill="none" stroke="${stroke}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="#ffffff47" stroke-width=".9" stroke-linecap="round" transform="translate(-.6 -.6)"/>${live ? `<path d="${d}" fill="none" stroke="#fffbe6" stroke-width="1.4" stroke-linecap="round" class="dg-live"/>` : ''}${ends}</g>`;
}

/** The whole diagram as a standalone SVG. */
export function renderDiagram(diagram: Diagram, options: RenderOptions = {}): string {
    const uid = options.uid ?? 'dg';
    const box = diagramBounds(diagram, options.pad, options.cropBoard);
    const order = diagram.parts
        .map((p, i) => ({ i, rank: { board: 0, breadboard: 1, part: 2 }[partDef(p.type).role] }))
        .sort((a, b) => a.rank - b.rank || a.i - b.i);
    const parts = order.map(({ i }) => renderPart(diagram, i, uid, options.states?.[diagram.parts[i].id])).join('');
    const wires =
        diagram.connections.map((_, i) => renderWire(diagram, i, options.liveWires?.has(i))).join('') +
        (options.names ? renderLabels(diagram) : '');
    const view = `${r2(box.x)} ${r2(box.y)} ${r2(box.w)} ${r2(box.h)}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}" role="img" aria-label="${esc(options.title ?? 'Wiring diagram')}" class="dg"><style>${DIAGRAM_CSS}</style><defs>${partDefs(uid)}</defs><rect x="${r2(box.x)}" y="${r2(box.y)}" width="${r2(box.w)}" height="${r2(box.h)}" fill="#14261d"/><rect x="${r2(box.x)}" y="${r2(box.y)}" width="${r2(box.w)}" height="${r2(box.h)}" fill="url(#${uid}-mat)"/>${parts}${wires}</svg>`;
}
