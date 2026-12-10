import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { Cancelled, addToApp } from '../src/flow.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

function app(cargo, appRs) {
    const dir = mkdtempSync(join(tmpdir(), 'clp-app-'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'Cargo.toml'), cargo);
    writeFileSync(join(dir, 'src', 'app.rs'), appRs);
    writeFileSync(join(dir, 'src', 'lib.rs'), 'mod app;\n');
    return dir;
}

test('stopping at the app.rs question writes nothing', async () => {
    const cargo = fixture('cargo-0.2.toml');
    const appRs = fixture('app-no-providers.rs');
    const dir = app(cargo, appRs);
    await assert.rejects(
        addToApp(dir, cargo, {
            args: { build: false },
            interactive: true,
            confirm: async () => {
                throw new Cancelled();
            },
        }),
        Cancelled,
    );
    assert.equal(readFileSync(join(dir, 'Cargo.toml'), 'utf8'), cargo);
    assert.equal(readFileSync(join(dir, 'src', 'app.rs'), 'utf8'), appRs);
    assert.equal(readFileSync(join(dir, 'src', 'lib.rs'), 'utf8'), 'mod app;\n');
    assert.equal(existsSync(join(dir, 'src', 'hardware.rs')), false);
});

test('an app that has laravel-pi goes straight to the build', async () => {
    const cargo = fixture('cargo-has-pi.toml');
    const appRs = fixture('app-no-providers.rs');
    const dir = app(cargo, appRs);
    const result = await addToApp(dir, cargo, {
        args: { build: false },
        interactive: true,
        confirm: async () => assert.fail('no question expected'),
    });
    assert.equal(result.built, false);
    assert.equal(readFileSync(join(dir, 'src', 'app.rs'), 'utf8'), appRs);
    assert.equal(existsSync(join(dir, 'src', 'hardware.rs')), false);
});
