/**
 * Which diagram parts are lit, pressed, or turned, from the pins. No React and
 * no API, so the course site draws live diagrams with it too.
 */
import { type DerivedPart, type Diagram, buildNets } from './diagram';
import type { PartState } from './diagram-parts';
import type { Device, Part, PinSnapshot } from './gpio';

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

/** Live state of each diagram part, from its pin. */
export function liveStates(
    derived: DerivedPart[],
    pins: PinSnapshot[],
    wiring: Part[],
    devices: Device[],
): Record<string, PartState> {
    const byBcm = new Map(pins.map((p) => [p.bcm, p]));
    const states: Record<string, PartState> = {};
    for (const d of derived) {
        const device = devices.find((x) => x.name === d.name);
        if (d.kind === 'servo') {
            const angle = device?.state?.angle;
            states[d.id] = { angle: typeof angle === 'number' ? angle : 90 };
            continue;
        }
        if (d.kind === 'display') {
            const text = device?.state?.text;
            states[d.id] = typeof text === 'string' ? { text } : {};
            continue;
        }
        if (d.bcm === null) continue;
        const pin = byBcm.get(d.bcm);
        const declared = wiring.find((p) => p.pin === d.bcm);
        if (declared) {
            states[d.id] = { on: partActive(declared, pin) };
        } else if (pin) {
            const kind = d.kind === 'dimmer' ? 'led' : d.kind === 'temperature' ? 'output' : d.kind;
            states[d.id] = {
                on: partActive({ name: d.name, pin: d.bcm, kind, label: d.name, active_low: d.kind === 'relay' }, pin),
            };
        }
        if (pin?.pwm && (d.kind === 'dimmer' || d.kind === 'buzzer')) states[d.id] = { on: true };
    }
    return states;
}

/** The wires that carry a GPIO pin that is high or running PWM. */
export function liveWires(diagram: Diagram, pins: PinSnapshot[]): Set<number> {
    const pi = diagram.parts.find((p) => p.type === 'board-raspberry-pi');
    if (!pi) return new Set();
    const nets = buildNets(diagram);
    const hot = new Set(
        pins.filter((p) => p.mode !== 'input' && (p.level === 'high' || p.pwm)).map((p) => nets.of(`${pi.id}:GPIO${p.bcm}`)),
    );
    const live = new Set<number>();
    diagram.connections.forEach(([from], i) => {
        if (hot.has(nets.of(from))) live.add(i);
    });
    return live;
}
