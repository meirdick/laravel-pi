/** Settings the crate writes into the HTML shell as `window.LaravelPi`. */
export interface PiConfig {
    /** Path where the dashboard lives, such as `/pi`. */
    base: string;
    /** Path of the JSON API, such as `/api/pi`. */
    api: string;
    /** App name. */
    name: string;
    /** True when the dashboard needs an access code. */
    locked: boolean;
    /** True when this browser has the access cookie. */
    paired: boolean;
    laravelVersion: string;
    /** Pin driver: `mock`, `linux`, `rppal`, or `remote`. Telemetry also has it. */
    driver: string | null;
    /** This machine's name, such as `raspberrypi`. */
    host: string;
}

declare global {
    interface Window {
        LaravelPi?: Partial<PiConfig>;
    }
}

function trimSlash(path: string): string {
    return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

const raw = window.LaravelPi ?? {};

export const config: PiConfig = {
    base: trimSlash(raw.base ?? '/pi'),
    api: trimSlash(raw.api ?? '/api/pi'),
    name: raw.name ?? 'Laravel Pi',
    locked: raw.locked ?? false,
    paired: raw.paired ?? true,
    laravelVersion: raw.laravelVersion ?? '',
    driver: raw.driver ?? null,
    host: raw.host ?? 'this computer',
};

/** True when this browser must enter the access code first. */
export const needsPairing = config.locked && !config.paired;

/**
 * Where to go after pairing: `?next=` if it is a local path, else the base.
 * Rejects `//host` and other off-site targets.
 */
export function nextPath(): string {
    const next = new URLSearchParams(window.location.search).get('next');
    if (next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\')) return next;
    return config.base || '/';
}
