import DeclareHint from '../components/DeclareHint';
import DeviceCard from '../components/DeviceCard';
import { Layout } from '../components/Layout';
import LearnCard from '../components/LearnCard';
import { Button, Card, ErrorBanner, EventFeed, MetricCard, StatusPill, useAction } from '../components/ui';
import { api } from '../lib/api';
import {
    type Part,
    type PiState,
    type PinSnapshot,
    type Telemetry,
    KIND_LABEL,
    formatUptime,
    partAction,
    partActive,
    partExtras,
    partStateLabel,
    useHeld,
} from '../lib/gpio';
import { Link } from '../lib/router';

interface Props {
    state: PiState;
    connected: boolean;
    setTelemetry: (telemetry: Telemetry) => void;
    setDeviceState: (name: string, state: unknown) => void;
}

export default function Home({ state, connected, setTelemetry, setDeviceState }: Props) {
    const { pins, telemetry, events, wiring, devices, header } = state;
    const { busy, error, run, clearError } = useAction();
    const byBcm = new Map(pins.map((p) => [p.bcm, p]));
    const physicalOf = (bcm: number) => header.find((h) => h.bcm === bcm)?.physical;

    const highCount = pins.filter((p) => p.level === 'high').length;
    const interruptCount = events.filter((e) => e.kind === 'interrupt').length;

    return (
        <Layout current="home" title="Home" telemetry={telemetry} connected={connected}>
            <div className="space-y-6">
                {error && <ErrorBanner message={error} onClose={clearError} />}

                <section aria-label="Telemetry" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <MetricCard
                        label="App memory (RSS)"
                        value={`${telemetry.process_rss_mb.toFixed(1)} MB`}
                        sub="One static Rust binary"
                        accent="text-brand"
                    />
                    <MetricCard
                        label="System memory"
                        value={`${telemetry.system_mem_used_mb.toFixed(0)} / ${telemetry.system_mem_total_mb.toFixed(0)} MB`}
                        sub={`Load ${telemetry.load_average_1m.toFixed(2)}`}
                    />
                    <MetricCard
                        label="CPU temperature"
                        value={telemetry.cpu_temp_c !== null ? `${telemetry.cpu_temp_c.toFixed(1)} °C` : 'Not available'}
                        sub="Thermal zone 0"
                    />
                    <MetricCard
                        label="Uptime"
                        value={formatUptime(telemetry.uptime_seconds)}
                        sub={`${interruptCount} ${interruptCount === 1 ? 'interrupt' : 'interrupts'} logged`}
                    />
                </section>

                <LearnCard />

                <section aria-label="Parts" className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                    <Card className="flex flex-col justify-between">
                        <div>
                            <div className="flex items-center justify-between gap-2">
                                <span className="font-mono text-xs text-zinc-400">On the board</span>
                                <StatusPill
                                    active={telemetry.onboard_led_on}
                                    label={telemetry.onboard_led_on ? 'On' : 'Off'}
                                />
                            </div>
                            <h2 className="mt-2 text-lg font-semibold text-white">ACT LED</h2>
                            <p className="mt-1 text-xs text-zinc-400">
                                The green LED on the Pi, through{' '}
                                <code className="text-zinc-300">/sys/class/leds/ACT</code>. Needs no wires.
                            </p>
                        </div>
                        <button
                            type="button"
                            disabled={busy === 'act'}
                            onClick={() =>
                                run('act', async () => {
                                    const res = await api.post<{ on: boolean; telemetry?: Telemetry }>(
                                        '/onboard-led/toggle',
                                    );
                                    if (res?.telemetry) setTelemetry(res.telemetry);
                                })
                            }
                            className="mt-4 w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                        >
                            {busy === 'act' ? 'Switching' : telemetry.onboard_led_on ? 'Turn off ACT LED' : 'Turn on ACT LED'}
                        </button>
                    </Card>

                    {wiring.map((part) => (
                        <PartCard
                            key={part.name}
                            part={part}
                            pin={byBcm.get(part.pin)}
                            physical={physicalOf(part.pin)}
                            busy={busy}
                            run={run}
                        />
                    ))}

                    {devices.map((device) => (
                        <DeviceCard
                            key={device.name}
                            device={device}
                            physicalOf={physicalOf}
                            busy={busy}
                            run={run}
                            onState={setDeviceState}
                        />
                    ))}

                    {wiring.length === 0 && devices.length === 0 && (
                        <Card className="md:col-span-1 lg:col-span-2">
                            <DeclareHint />
                            <p className="mt-3 text-xs text-zinc-500">
                                Until then, try any pin on the{' '}
                                <Link to="/board" className="font-medium text-brand hover:underline">
                                    board
                                </Link>{' '}
                                or the{' '}
                                <Link to="/workbench" className="font-medium text-brand hover:underline">
                                    workbench
                                </Link>
                                .
                            </p>
                        </Card>
                    )}
                </section>

                <Card>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h2 className="text-base font-semibold text-white">Pins</h2>
                            <p className="text-xs text-zinc-400">
                                {highCount} of {pins.length} GPIO pins high. Updates live.
                            </p>
                        </div>
                        <Button variant="quiet" disabled={busy === 'alloff'} onClick={() => run('alloff', () => api.post('/all-off'))}>
                            All outputs off
                        </Button>
                    </div>
                    <ul className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                        {pins.map((pin) => (
                            <li
                                key={pin.bcm}
                                className={`rounded-xl border px-3 py-2 ${
                                    pin.level === 'high'
                                        ? 'border-emerald-500/50 bg-emerald-500/10'
                                        : 'border-zinc-800 bg-zinc-950/60'
                                }`}
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-sm font-semibold text-white">{pin.label}</span>
                                    <span
                                        aria-label={pin.level}
                                        className={`h-2 w-2 shrink-0 rounded-full ${
                                            pin.level === 'high' ? 'bg-emerald-400' : 'bg-zinc-600'
                                        }`}
                                    />
                                </div>
                                <div className="mt-0.5 font-mono text-[11px] text-zinc-500">
                                    {pin.label !== `GPIO ${pin.bcm}` && `GPIO ${pin.bcm} · `}pin {pin.physical_pin} ·{' '}
                                    {pin.pwm ? 'pwm' : pin.mode}
                                </div>
                            </li>
                        ))}
                    </ul>
                </Card>

                <Card>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <h2 className="text-base font-semibold text-white">Live events</h2>
                            <p className="text-xs text-zinc-400">Each pin change on the Pi, as it happens.</p>
                        </div>
                        <Link to="/workbench" className="text-xs font-medium text-brand hover:underline">
                            Open the workbench
                        </Link>
                    </div>
                    <div className="mt-4">
                        <EventFeed events={events} empty="No events yet. Toggle a pin or the ACT LED." />
                    </div>
                </Card>
            </div>
        </Layout>
    );
}

function PartCard({
    part,
    pin,
    physical,
    busy,
    run,
}: {
    part: Part;
    pin: PinSnapshot | undefined;
    physical: number | undefined;
    busy: string | null;
    run: (key: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
    const active = useHeld(partActive(part, pin), part.kind === 'buzzer' ? 500 : part.kind === 'button' ? 300 : 0);
    const main = partAction(part, active);
    const extras = partExtras(part);
    const key = `part-${part.name}`;

    return (
        <Card className="flex flex-col justify-between">
            <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs text-zinc-400">
                        GPIO {part.pin}
                        {physical ? ` · pin ${physical}` : ''} · {KIND_LABEL[part.kind]}
                    </span>
                    <StatusPill active={active} label={partStateLabel(part, active, pin)} />
                </div>
                <h2 className="mt-2 truncate text-lg font-semibold text-white">{part.label || part.name}</h2>
                <p className="mt-1 truncate font-mono text-xs text-zinc-500">
                    {part.name}
                    {part.active_low ? ' · active low' : ''}
                </p>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
                {main ? (
                    <Button variant="primary" className="flex-1" disabled={busy === key} onClick={() => run(key, main.run)}>
                        {main.label}
                    </Button>
                ) : (
                    <p className="text-xs text-zinc-500">Input only. The Pi reads this pin.</p>
                )}
                {extras.map((extra) => (
                    <Button
                        key={extra.label}
                        disabled={busy === `${key}-${extra.label}`}
                        onClick={() => run(`${key}-${extra.label}`, extra.run)}
                    >
                        {extra.label}
                    </Button>
                ))}
            </div>
        </Card>
    );
}
