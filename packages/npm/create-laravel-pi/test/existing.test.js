import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { addedLines, addEnvKeys, addHardwareModule, addProviders, frameworkVersion, hasPi, supported } from '../src/existing.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const count = (text, part) => text.split(part).length - 1;

test('0.1 apps are refused before any write', () => {
    assert.equal(frameworkVersion(fixture('cargo-0.1.toml')), '0.1');
    assert.equal(supported('0.1'), false);
    assert.equal(supported('0.3'), false);
    assert.equal(supported(null), false);
});

test('0.2 apps are supported', () => {
    assert.equal(frameworkVersion(fixture('cargo-0.2.toml')), '0.2');
    assert.equal(frameworkVersion(fixture('cargo-has-pi.toml')), '0.2.0');
    assert.ok(supported('0.2'));
    assert.ok(supported('0.2.3'));
    assert.ok(supported('^0.2'));
    assert.equal(supported('0.20'), false);
});

test('an app with laravel-pi is found', () => {
    assert.ok(hasPi(fixture('cargo-has-pi.toml')));
    assert.equal(hasPi(fixture('cargo-0.2.toml')), false);
});

test('providers go inside with_providers', () => {
    const { text, changed, placed } = addProviders(fixture('app-starter.rs'));
    assert.ok(changed && placed);
    assert.equal(count(text, 'providers.add(GpioServiceProvider::wiring(hardware::wiring));'), 1);
    assert.equal(count(text, 'providers.add(PiServiceProvider);'), 1);
    assert.equal(count(text, '.with_providers('), 1);
    assert.match(text, /^use laravel_pi::PiServiceProvider;$/m);
    assert.match(text, /^use laravel_rust_gpio::GpioServiceProvider;$/m);
    assert.match(text, /^use crate::hardware;$/m);
    assert.ok(text.includes('InspireServiceProvider'));
});

test('an app with no with_providers gets one', () => {
    const { text, changed, placed } = addProviders(fixture('app-no-providers.rs'));
    assert.ok(changed && placed);
    assert.ok(text.includes('    Application::configure()\n        .with_providers(|providers| {\n'));
    assert.equal(count(text, 'providers.add(PiServiceProvider);'), 1);
});

test('providers are not added twice', () => {
    const before = fixture('app-has-pi.rs');
    const { text, changed, placed } = addProviders(before);
    assert.equal(changed, false);
    assert.equal(placed, true);
    assert.equal(text, before);
});

test('an app.rs with no anchor is not changed', () => {
    const before = fixture('app-unknown.rs');
    const { text, changed, placed } = addProviders(before);
    assert.equal(placed, false);
    assert.equal(changed, false);
    assert.equal(text, before);
});

test('env keys are added once', () => {
    const out = addEnvKeys('APP_NAME=x\nPI_HOST=a\n');
    assert.match(out, /^GPIO_DRIVER=auto$/m);
    assert.match(out, /^PI_ACCESS_CODE=$/m);
    assert.match(out, /^PI_HOST=a$/m);
    assert.equal(count(out, 'PI_HOST='), 1);
    assert.equal(addEnvKeys(out), out);
});

test('lib.rs gets the hardware module once', () => {
    const out = addHardwareModule('mod app;\npub mod config;\n\npub use app::create;\n');
    assert.equal(out, 'mod app;\npub mod config;\npub mod hardware;\n\npub use app::create;\n');
    assert.equal(addHardwareModule(out), out);
    assert.equal(addHardwareModule('mod hardware;\n'), 'mod hardware;\n');
});

test('the shown change lists every added line in order', () => {
    const before = fixture('app-no-providers.rs');
    const { text } = addProviders(before);
    const added = addedLines(before, text);
    assert.deepEqual(added.slice(-4), [
        '        .with_providers(|providers| {',
        '            providers.add(GpioServiceProvider::wiring(hardware::wiring));',
        '            providers.add(PiServiceProvider);',
        '        })',
    ]);
    assert.equal(added.length, 7);
});

test('imports go into the right groups', () => {
    const { text } = addProviders(fixture('app-no-providers.rs'));
    const head = text.slice(0, text.indexOf('laravel::db::migrations!'));
    assert.match(head, /use laravel::\{Application, inertia\};\nuse laravel_pi::PiServiceProvider;\nuse laravel_rust_gpio::GpioServiceProvider;\n\n/);
    assert.match(head, /use crate::hardware;\nuse crate::http::middleware::HandleInertiaRequests;\nuse crate::routes;\n/);
});

test('the hardware module goes in sorted order', () => {
    const lib = 'mod app;\nmod console;\npub mod listeners;\n#[path = "../db/mod.rs"]\npub mod seeders;\n';
    assert.equal(
        addHardwareModule(lib),
        'mod app;\nmod console;\npub mod hardware;\npub mod listeners;\n#[path = "../db/mod.rs"]\npub mod seeders;\n',
    );
    const late = 'mod app;\n#[path = "../db/mod.rs"]\npub mod seeders;\n';
    assert.equal(addHardwareModule(late), 'mod app;\npub mod hardware;\n#[path = "../db/mod.rs"]\npub mod seeders;\n');
});

test('an app with only the GPIO provider gets only the Pi provider', () => {
    const before = fixture('app-has-gpio.rs');
    const { text, changed, placed, needsHardware } = addProviders(before);
    assert.ok(changed && placed);
    assert.equal(needsHardware, false);
    assert.equal(count(text, 'GpioServiceProvider::wiring('), 1);
    assert.equal(count(text, 'providers.add(PiServiceProvider);'), 1);
    assert.equal(count(text, 'GpioServiceProvider'), 2);
    assert.doesNotMatch(text, /use crate::hardware;/);
    assert.match(text, /^use laravel_pi::PiServiceProvider;$/m);
});

test('a new app needs src/hardware.rs', () => {
    assert.equal(addProviders(fixture('app-no-providers.rs')).needsHardware, true);
});
