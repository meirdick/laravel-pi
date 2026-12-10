import { spawnSync } from 'node:child_process';

const shell = process.platform === 'win32';

function output(run, command, args) {
    const result = run(command, args, { encoding: 'utf8', shell });
    if (!result || result.status !== 0 || result.error) return null;
    return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
}

/** `true` when version `a` (x.y.z) is at least `b`. */
function atLeast(a, b) {
    const [x, y] = [a, b].map((v) => v.split('.').map(Number));
    for (let i = 0; i < 3; i++) {
        if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
    }
    return true;
}

/**
 * Check the tools a Laravel Pi app needs.
 * Rust and Node are required. The Laravel CLI, ssh, and rsync only give a warning.
 *
 * @returns {{ ok: boolean, missing: { name: string, install: string, required: boolean }[] }}
 */
export function checkTools(run = spawnSync, nodeVersion = process.versions.node) {
    const missing = [];
    if (output(run, 'cargo', ['--version']) === null) {
        missing.push({ name: 'Rust', install: 'https://rustup.rs', required: true });
    }
    if (!atLeast(nodeVersion, '22.18.0')) {
        missing.push({ name: 'Node 22.18 or newer', install: 'https://nodejs.org', required: true });
    }
    const laravel = output(run, 'laravel', ['--version']);
    if (laravel === null || !laravel.startsWith('Laravel CLI')) {
        missing.push({
            name: 'the Laravel CLI',
            install: 'https://laravel.com/rust/docs/installation',
            required: false,
        });
    }
    if (output(run, 'ssh', ['-V']) === null) {
        missing.push({ name: 'ssh', install: 'your system package manager (openssh)', required: false });
    }
    if (output(run, 'rsync', ['--version']) === null) {
        missing.push({ name: 'rsync', install: 'your system package manager (rsync)', required: false });
    }
    return { ok: !missing.some((m) => m.required), missing };
}
