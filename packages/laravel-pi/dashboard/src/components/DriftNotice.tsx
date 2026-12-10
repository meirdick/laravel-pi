import { type AppPart, type DerivedPart, type Match, compareWiring } from '../lib/diagram';
import type { Device, Part } from '../lib/gpio';
import { Link } from '../lib/router';

/** The parts the app declares in src/hardware.rs, for `compareWiring`. */
export function appPartsOf(wiring: Part[], devices: Device[]): AppPart[] {
    return [
        ...wiring.map((p) => ({ name: p.name, kind: p.kind, pins: [p.pin] })),
        ...devices.map((d) => ({ name: d.name, kind: d.kind, pins: d.pins })),
    ];
}

/** The places where the drawing and src/hardware.rs disagree. */
export function drift(derived: DerivedPart[], wiring: Part[], devices: Device[]): Match[] {
    return compareWiring(derived, appPartsOf(wiring, devices)).filter((m) => m.status !== 'same');
}

/** A warning when the drawing and the code disagree. Nothing when they agree. */
export default function DriftNotice({
    mismatches,
    editLink,
    className = '',
}: {
    mismatches: Match[];
    editLink?: boolean;
    className?: string;
}) {
    if (mismatches.length === 0) return null;
    return (
        <div role="status" className={`rounded-xl bg-amber-500/10 px-4 py-3 text-xs ring-1 ring-amber-500/30 ${className}`}>
            <p className="font-medium text-amber-200">The drawing and src/hardware.rs do not match.</p>
            <ul className="mt-1.5 space-y-1 text-amber-100/80">
                {mismatches.map((m) => (
                    <li key={m.name}>
                        <span className="font-mono">{m.name}</span>: {m.message}
                    </li>
                ))}
            </ul>
            <p className="mt-2 text-amber-100/60">
                The pins follow the code. Fix the code and deploy, or fix the drawing
                {editLink ? (
                    <>
                        {' '}
                        on the{' '}
                        <Link to="/wiring" className="underline hover:text-white">
                            Wiring page
                        </Link>
                    </>
                ) : null}
                .
            </p>
        </div>
    );
}
