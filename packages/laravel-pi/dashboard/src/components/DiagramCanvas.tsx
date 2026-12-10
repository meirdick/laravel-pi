import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
    type Box,
    type DerivedPart,
    type Diagram,
    type DiagramPart,
    type Point,
    partBox,
    partPins,
    pinPoint,
    splitRef,
} from '../lib/diagram';
import { BREADBOARDS, partDef, partDefs, r2 } from '../lib/diagram-parts';
import { DIAGRAM_CSS, diagramBounds, renderLabels, renderPart, renderWire, wirePath } from '../lib/diagram-svg';
import { liveStates, liveWires } from '../lib/diagram-live';
import type { Device, Part, PinSnapshot } from '../lib/gpio';

export { liveStates, liveWires };

/**
 * A wiring diagram on the page.
 *
 * - Live (`edit` off): parts light up from the pins, and a click selects or
 *   uses a part.
 * - Edit: drag parts, click a pin and then another pin to draw a wire, click a
 *   wire or a part to select it.
 */

export type DiagramSelection = { type: 'part'; id: string } | { type: 'wire'; index: number } | null;

interface Props {
    diagram: Diagram;
    label: string;
    /** Each diagram part's GPIO pin and kind, from `analyzeDiagram`. */
    derived: DerivedPart[];
    pins?: PinSnapshot[];
    wiring?: Part[];
    devices?: Device[];
    edit?: boolean;
    selection?: DiagramSelection;
    onSelect?: (selection: DiagramSelection) => void;
    /** A double click, or Enter, on a part in live mode. */
    onActivate?: (id: string) => void;
    /** `coalesce` is true for the moves of a drag after the first: one undo step per drag. */
    onChange?: (diagram: Diagram, coalesce?: boolean) => void;
    /** The color for a new wire from this pin. */
    wireColor?: (from: string) => string;
    /** In edit mode, show a bin while a part is dragged. Dropping the part on it removes it and its wires. */
    bin?: boolean;
}

const SNAP = 5;

/** Move a part so the first of its pins near a breadboard hole sits in it. */
function snapToHoles(diagram: Diagram, part: DiagramPart): DiagramPart {
    if (part.type in BREADBOARDS || part.type === 'board-raspberry-pi') return part;
    const holes = diagram.parts
        .filter((p) => p.type in BREADBOARDS && p.id !== part.id)
        .flatMap((bb) => partPins(bb).map((pin) => pin.at));
    let best: { dx: number; dy: number; d: number } | null = null;
    for (const pin of partPins(part)) {
        for (const hole of holes) {
            const dx = hole.x - pin.at.x;
            const dy = hole.y - pin.at.y;
            const d = Math.hypot(dx, dy);
            if (d <= SNAP && (!best || d < best.d)) best = { dx, dy, d };
        }
    }
    return best ? { ...part, left: r2(part.left + best.dx), top: r2(part.top + best.dy) } : part;
}

/**
 * A route for a new wire to a Pi header pin: along a lane just above the board,
 * then straight into the pin, so the wire does not run along the header and
 * cover its pins. Each wire to the Pi gets the next lane up.
 */
function headerRoute(diagram: Diagram, from: string, to: string): string[] {
    const piOf = (ref: string) => diagram.parts.find((p) => p.id === splitRef(ref)[0] && p.type === 'board-raspberry-pi');
    const pi = piOf(to) ?? piOf(from);
    if (!pi || (piOf(to) && piOf(from))) return [];
    const taken = diagram.connections.filter(([a, b]) => piOf(a) === pi || piOf(b) === pi).length;
    const lane = pi.top - 10 - (taken % 8) * 6;
    const other = pinPoint(diagram, piOf(to) ? from : to);
    if (!other) return [];
    const move = `v${r2(lane - other.y)}`;
    return piOf(to) ? [move] : ['*', move];
}

function grow(box: Box, by: number): Box {
    return { x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 };
}

export default function DiagramCanvas({
    diagram,
    label,
    derived,
    pins = [],
    wiring = [],
    devices = [],
    edit = false,
    selection = null,
    onSelect,
    onActivate,
    onChange,
    wireColor,
    bin = false,
}: Props) {
    const svgRef = useRef<SVGSVGElement>(null);
    const [drag, setDrag] = useState<{ id: string; start: Point; left: number; top: number; moved: boolean } | null>(
        null,
    );
    const [pending, setPending] = useState<{ from: string; at: Point } | null>(null);
    const [pointer, setPointer] = useState<Point | null>(null);
    const binRef = useRef<HTMLDivElement>(null);
    const [overBin, setOverBin] = useState(false);
    const onBin = (e: { clientX: number; clientY: number }) => {
        const r = binRef.current?.getBoundingClientRect();
        return Boolean(r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
    };
    const [hoverPin, setHoverPin] = useState<string | null>(null);

    // Keep the view still while a part moves; fit it again when the drag ends.
    const fitKey = drag ? 'drag' : JSON.stringify(diagram.parts.map((p) => [p.left, p.top, p.rotate, p.type, p.attrs]));
    const lastBox = useRef<Box | null>(null);
    const box = useMemo(() => {
        if (drag && lastBox.current) return lastBox.current;
        const fitted = diagramBounds(diagram, edit ? 60 : 24);
        lastBox.current = fitted;
        return fitted;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fitKey, edit]);

    const states = useMemo(() => liveStates(derived, pins, wiring, devices), [derived, pins, wiring, devices]);
    const hotWires = useMemo(() => (edit ? new Set<number>() : liveWires(diagram, pins)), [diagram, pins, edit]);

    const order = useMemo(
        () =>
            diagram.parts
                .map((p, i) => ({ i, rank: { board: 0, breadboard: 1, part: 2 }[partDef(p.type).role] }))
                .sort((a, b) => a.rank - b.rank || a.i - b.i)
                .map(({ i }) => i),
        [diagram.parts],
    );
    const partsHtml = order.map((i) => renderPart(diagram, i, 'pi-dg', states[diagram.parts[i].id])).join('');
    const wiresHtml =
        diagram.connections.map((_, i) => renderWire(diagram, i, hotWires.has(i))).join('') + renderLabels(diagram);

    useEffect(() => {
        if (!pending) return;
        const cancel = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setPending(null);
        };
        window.addEventListener('keydown', cancel);
        return () => window.removeEventListener('keydown', cancel);
    }, [pending]);

    function toDiagram(e: { clientX: number; clientY: number }): Point {
        const svg = svgRef.current;
        const ctm = svg?.getScreenCTM();
        if (!svg || !ctm) return { x: 0, y: 0 };
        const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
        return { x: p.x, y: p.y };
    }

    function hit(target: EventTarget | null): DiagramSelection {
        const el = target instanceof Element ? target : null;
        const wire = el?.closest('[data-wire]');
        if (wire) return { type: 'wire', index: Number(wire.getAttribute('data-wire')) };
        const part = el?.closest('[data-part]');
        if (part) return { type: 'part', id: part.getAttribute('data-part') ?? '' };
        return null;
    }

    function onPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
        if (e.button !== 0) return;
        if ((e.target as Element).closest('[data-pin]')) return;
        const target = hit(e.target);
        onSelect?.(target);
        if (!edit || target?.type !== 'part' || pending) return;
        const part = diagram.parts.find((p) => p.id === target.id);
        if (!part) return;
        svgRef.current?.setPointerCapture(e.pointerId);
        setDrag({ id: part.id, start: toDiagram(e), left: part.left, top: part.top, moved: false });
    }

    function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
        const at = toDiagram(e);
        if (pending) setPointer(at);
        if (!drag || !onChange) return;
        const dx = at.x - drag.start.x;
        const dy = at.y - drag.start.y;
        if (!drag.moved && Math.hypot(dx, dy) < 2) return;
        const parts = diagram.parts.map((p) =>
            p.id === drag.id ? snapToHoles(diagram, { ...p, left: r2(drag.left + dx), top: r2(drag.top + dy) }) : p,
        );
        if (!drag.moved) setDrag({ ...drag, moved: true });
        onChange({ ...diagram, parts }, drag.moved);
        if (bin) setOverBin(onBin(e));
    }

    function onPointerUp(e: ReactPointerEvent<SVGSVGElement>) {
        // Dropped on the bin: remove the part and its wires, in the same undo step as the drag.
        if (bin && drag?.moved && onChange && onBin(e)) {
            onChange(
                {
                    ...diagram,
                    parts: diagram.parts.filter((p) => p.id !== drag.id),
                    connections: diagram.connections.filter(
                        ([a, b]) => splitRef(a)[0] !== drag.id && splitRef(b)[0] !== drag.id,
                    ),
                },
                true,
            );
            onSelect?.(null);
        }
        setOverBin(false);
        setDrag(null);
    }

    function clickPin(ref: string) {
        if (!edit || !onChange) return;
        if (!pending) {
            const at = pinPoint(diagram, ref);
            if (at) {
                setPending({ from: ref, at });
                setPointer(at);
            }
            return;
        }
        if (pending.from !== ref) {
            const color = wireColor?.(pending.from) ?? 'green';
            onChange({
                ...diagram,
                connections: [...diagram.connections, [pending.from, ref, color, headerRoute(diagram, pending.from, ref)]],
            });
            onSelect?.({ type: 'wire', index: diagram.connections.length });
        }
        setPending(null);
    }

    // Pin targets in edit mode. Breadboard holes are small; part pins a bit larger.
    const pinTargets = edit
        ? diagram.parts.flatMap((part) =>
              partPins(part).map((pin) => ({
                  ref: `${part.id}:${pin.name}`,
                  at: pin.at,
                  title: `${part.id}:${pin.name}${pin.title ? ` · ${pin.title}` : ''}`,
                  hole: part.type in BREADBOARDS,
              })),
          )
        : [];

    const selectedPart = selection?.type === 'part' ? diagram.parts.find((p) => p.id === selection.id) : undefined;
    const selectedBox = selectedPart ? grow(partBox(selectedPart), 4) : null;
    const selectedWire = selection?.type === 'wire' ? diagram.connections[selection.index] : undefined;
    const hover = hoverPin ? pinTargets.find((p) => p.ref === hoverPin) : undefined;

    const svg = (
        <svg
            ref={svgRef}
            viewBox={`${r2(box.x)} ${r2(box.y)} ${r2(box.w)} ${r2(box.h)}`}
            role="group"
            aria-label={label}
            className={`block h-auto w-full touch-none select-none ${edit ? (pending ? 'cursor-crosshair' : 'cursor-default') : ''}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={(e) => {
                const target = hit(e.target);
                if (!edit && target?.type === 'part') onActivate?.(target.id);
            }}
        >
            <style>{DIAGRAM_CSS}</style>
            <defs dangerouslySetInnerHTML={{ __html: partDefs('pi-dg') }} />
            <rect x={box.x - 2000} y={box.y - 2000} width={box.w + 4000} height={box.h + 4000} fill="#14261d" />
            <rect x={box.x - 2000} y={box.y - 2000} width={box.w + 4000} height={box.h + 4000} fill="url(#pi-dg-mat)" />
            <g
                className={edit ? '[&_[data-part]]:cursor-move [&_[data-wire]]:cursor-pointer' : '[&_[data-part]]:cursor-pointer'}
                dangerouslySetInnerHTML={{ __html: partsHtml + wiresHtml }}
            />

            {selectedBox && (
                <rect
                    x={selectedBox.x}
                    y={selectedBox.y}
                    width={selectedBox.w}
                    height={selectedBox.h}
                    rx="4"
                    fill="none"
                    stroke="#f53003"
                    strokeWidth="1.5"
                    strokeDasharray="5 3"
                    pointerEvents="none"
                />
            )}
            {selectedWire && selection?.type === 'wire' && (
                <path
                    d={wirePath(diagram, selection.index) ?? ''}
                    fill="none"
                    stroke="#f53003"
                    strokeWidth="6"
                    strokeOpacity=".45"
                    strokeLinecap="round"
                    pointerEvents="none"
                />
            )}

            {pinTargets.map((pin) => (
                <circle
                    key={pin.ref}
                    data-pin={pin.ref}
                    cx={r2(pin.at.x)}
                    cy={r2(pin.at.y)}
                    r={pin.hole ? 3.4 : 4.2}
                    className={`cursor-crosshair ${
                        pending?.from === pin.ref
                            ? 'fill-[#f53003]'
                            : pin.hole
                              ? 'fill-transparent hover:fill-[#f53003]/70'
                              : 'fill-white/10 stroke-white/50 hover:fill-[#f53003]/80'
                    }`}
                    strokeWidth={0.8}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => clickPin(pin.ref)}
                    onPointerEnter={() => setHoverPin(pin.ref)}
                    onPointerLeave={() => setHoverPin((h) => (h === pin.ref ? null : h))}
                >
                    <title>{pin.title}</title>
                </circle>
            ))}

            {pending && pointer && (
                <path
                    d={`M ${r2(pending.at.x)} ${r2(pending.at.y)} L ${r2(pending.at.x)} ${r2(pointer.y)} L ${r2(pointer.x)} ${r2(pointer.y)}`}
                    fill="none"
                    stroke="#f53003"
                    strokeWidth="2.5"
                    strokeDasharray="5 4"
                    strokeLinecap="round"
                    pointerEvents="none"
                />
            )}

            {hover && (
                <g pointerEvents="none">
                    <rect
                        x={r2(hover.at.x + 6)}
                        y={r2(hover.at.y - 22)}
                        width={Math.max(40, splitRef(hover.ref)[1].length * 5.4 + 12)}
                        height="15"
                        rx="3"
                        fill="#0b0c0e"
                        fillOpacity=".9"
                    />
                    <text x={r2(hover.at.x + 12)} y={r2(hover.at.y - 11.5)} className="fill-white font-mono text-[8.5px]">
                        {splitRef(hover.ref)[1]}
                    </text>
                </g>
            )}
        </svg>
    );
    if (!bin) return svg;
    return (
        <div className="relative">
            {svg}
            {drag?.moved && (
                <div
                    ref={binRef}
                    aria-hidden="true"
                    className={`pointer-events-none fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-xl border-2 border-dashed px-4 py-3 text-sm font-medium transition ${
                        overBin ? 'scale-110 border-red-400 bg-red-500/30 text-red-100' : 'border-zinc-500 bg-zinc-900/85 text-zinc-300'
                    }`}
                >
                    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v7M14 10v7" />
                    </svg>
                    {overBin ? 'Let go to remove it' : 'Drop here to remove'}
                </div>
            )}
        </div>
    );
}
