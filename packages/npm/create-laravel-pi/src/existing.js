// Add Laravel Pi to a Laravel for Rust app that exists.

const GPIO_LINE = 'providers.add(GpioServiceProvider::wiring(hardware::wiring));';
const PI_LINE = 'providers.add(PiServiceProvider);';
const IMPORTS = ['use laravel_pi::PiServiceProvider;', 'use laravel_rust_gpio::GpioServiceProvider;', 'use crate::hardware;'];

/** The `laravel-rust` version requirement in Cargo.toml, such as "0.2". `null` if none. */
export function frameworkVersion(cargoToml) {
    const line = cargoToml.match(/^laravel-rust\s*=\s*(.*)$/m);
    if (!line) return null;
    const version = line[1].match(/^"([^"]+)"/) ?? line[1].match(/version\s*=\s*"([^"]+)"/);
    return version ? version[1] : null;
}

/** `true` for a 0.2.x requirement. */
export function supported(version) {
    if (!version) return false;
    return /^0\.2(\.|$)/.test(version.replace(/^[\^~=\s]+/, ''));
}

/** `true` when the app depends on laravel-pi. */
export function hasPi(cargoToml) {
    return /^laravel-pi\s*=/m.test(cargoToml);
}

const local = (line) => /^use (crate|super|self)::/.test(line);

/** Top-level `use` statements: start line, end line, and text of the first line. */
function useStatements(lines) {
    const found = [];
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].startsWith('use ')) continue;
        let end = i;
        while (!lines[end].trimEnd().endsWith(';') && end < lines.length - 1) end++;
        found.push({ start: i, end, text: lines[i] });
        i = end;
    }
    return found;
}

/** `true` when `name` is already imported from `crate` (`use crate::Name` or `use crate::{.., Name, ..}`). */
function imported(text, crate, name) {
    return new RegExp(`^use ${crate}::(\\{[^}]*\\b${name}\\b[^}]*\\}|${name});`, 'm').test(text);
}

/** Add each import in sorted order inside its group: crates first, then `crate::`. */
function addImports(text, wanted) {
    const lines = text.split('\n');
    for (const line of wanted.filter((l) => !text.includes(l))) {
        const uses = useStatements(lines);
        const group = uses.filter((u) => local(u.text) === local(line));
        const after = group.find((u) => u.text > line);
        if (after) {
            lines.splice(after.start, 0, line);
        } else if (group.length > 0) {
            lines.splice(group[group.length - 1].end + 1, 0, line);
        } else if (local(line)) {
            const last = uses[uses.length - 1];
            if (last) lines.splice(last.end + 1, 0, '', line);
            else lines.unshift(line, '');
        } else {
            const first = uses.find((u) => local(u.text));
            if (first) lines.splice(first.start, 0, line, '');
            else lines.unshift(line, '');
        }
    }
    return lines.join('\n');
}

/**
 * Register the GPIO and Pi providers in `src/app.rs`. A provider that is already registered is kept.
 * `placed: false`: no `with_providers` call and no `Application::configure()`. Nothing changed.
 * `needsHardware`: the GPIO provider was added with `hardware::wiring`, so `src/hardware.rs` is necessary.
 *
 * @returns {{ text: string, changed: boolean, placed: boolean, needsHardware: boolean }}
 */
export function addProviders(appRs) {
    const hasGpio = /\bGpioServiceProvider\b/.test(appRs.replace(/^use [^;]*;/gm, ''));
    const hasPiProvider = /\bPiServiceProvider\b/.test(appRs.replace(/^use [^;]*;/gm, ''));
    if (hasGpio && hasPiProvider) return { text: appRs, changed: false, placed: true, needsHardware: false };
    const adds = [...(hasGpio ? [] : [GPIO_LINE]), ...(hasPiProvider ? [] : [PI_LINE])];
    const wanted = [
        ...(hasPiProvider || imported(appRs, 'laravel_pi', 'PiServiceProvider') ? [] : [IMPORTS[0]]),
        ...(hasGpio || imported(appRs, 'laravel_rust_gpio', 'GpioServiceProvider') ? [] : [IMPORTS[1]]),
        ...(hasGpio || imported(appRs, 'crate', 'hardware') ? [] : [IMPORTS[2]]),
    ];
    const result = (text) => ({ text: addImports(text, wanted), changed: true, placed: true, needsHardware: !hasGpio });
    const block = appRs.match(/\.with_providers\(\|(\w+)\|\s*\{\n([ \t]*)/);
    if (block) {
        const [whole, name, indent] = block;
        const lines = adds.map((line) => `${indent}${line.replace('providers.', `${name}.`)}\n`).join('');
        const at = block.index + whole.length - indent.length;
        return result(appRs.slice(0, at) + lines + appRs.slice(at));
    }
    const configure = appRs.match(/^([ \t]*)(.*)Application::configure\(\)\n/m);
    if (configure) {
        const base = configure[1] + '    ';
        const call = [`${base}.with_providers(|providers| {`, ...adds.map((line) => `${base}    ${line}`), `${base}})`].join('\n');
        const at = configure.index + configure[0].length;
        return result(`${appRs.slice(0, at)}${call}\n${appRs.slice(at)}`);
    }
    return { text: appRs, changed: false, placed: false, needsHardware: false };
}

/** The lines to paste when `addProviders` cannot place them. */
export const providerLines = `${IMPORTS.join('\n')}

Application::configure()
    .with_providers(|providers| {
        ${GPIO_LINE}
        ${PI_LINE}
    })`;

const ENV_KEYS = [
    ['GPIO_DRIVER', 'auto', '# auto: real pins on a Pi, simulated pins elsewhere. Also: linux, rppal, mock.'],
    ['PI_HOST', '', '# The Pi for `laravel pi:deploy`, such as ada@raspberrypi.local. Set by `laravel pi:setup`.'],
    ['PI_ACCESS_CODE', '', '# Empty on a laptop: no lock. `pi:deploy` sets one on the Pi.'],
];

/** Add the Laravel Pi keys that are missing from an env file. */
export function addEnvKeys(envText) {
    const missing = ENV_KEYS.filter(([key]) => !new RegExp(`^${key}=`, 'm').test(envText));
    if (missing.length === 0) return envText;
    const block = missing.map(([key, value, comment]) => `${comment}\n${key}=${value}`).join('\n');
    return `${envText.trimEnd()}\n\n${block}\n`;
}

/** `src/hardware.rs` for an app that has none. */
export const hardwareRs = `//! Your parts: which part is on which pin. Use the names everywhere:
//! \`gpio.led("status_led")\` in code, \`laravel gpio:toggle status_led\` in a
//! terminal. The dashboard at \`/pi\` draws them.
//!
//! BCM numbers, not physical pin numbers: GPIO 17 is physical pin 11.

use laravel_rust_gpio::Wiring;

pub fn wiring(_pins: &mut Wiring) {
    // Add your parts here. For example, an LED with a 330 Ω resistor from
    // GPIO 17 (pin 11) to GND (pin 9):
    // pins.led("status_led", 17);
}
`;

/** Add \`pub mod hardware;\` to \`src/lib.rs\` if it is missing. */
export function addHardwareModule(libRs) {
    if (/^\s*(pub\s+)?mod hardware;/m.test(libRs)) return libRs;
    const lines = libRs.split('\n');
    const mods = lines.flatMap((line, index) => {
        const name = line.match(/^(?:pub\s+)?mod (\w+);/);
        return name ? [{ index, name: name[1] }] : [];
    });
    if (mods.length === 0) return `pub mod hardware;\n${libRs}`;
    const next = mods.find((m) => m.name > 'hardware');
    let at = next ? next.index : mods[mods.length - 1].index + 1;
    // Keep attributes such as #[path = ".."] on their module.
    while (next && at > 0 && lines[at - 1].startsWith('#[')) at--;
    lines.splice(at, 0, 'pub mod hardware;');
    return lines.join('\n');
}

/** The lines in `after` that are not in `before`, in order (a longest-common-subsequence diff). */
export function addedLines(before, after) {
    const a = before.split('\n');
    const b = after.split('\n');
    const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }
    const added = [];
    let i = 0;
    let j = 0;
    while (j < b.length) {
        if (i < a.length && a[i] === b[j]) {
            i++;
            j++;
        } else if (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1]) {
            i++;
        } else {
            added.push(b[j]);
            j++;
        }
    }
    return added;
}
