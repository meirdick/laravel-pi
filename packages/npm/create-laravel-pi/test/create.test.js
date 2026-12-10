import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UPDATE_ARGS, appName, crateName, rewriteManifest } from '../index.js';

test('folder names become crate and app names', () => {
    assert.equal(crateName('/tmp/My Porch Light'), 'my-porch-light');
    assert.equal(crateName('2fast'), 'app-2fast');
    assert.equal(appName('my-porch_light'), 'My Porch Light');
});

test('path dependencies become crates.io versions', () => {
    const manifest = '[package]\nname = "laravel-pi-starter"\n[dependencies]\nlaravel-rust-gpio = { path = "../packages/laravel-rust-gpio" }\nlaravel-pi = { path = "../packages/laravel-pi" }\n';
    const out = rewriteManifest(manifest, 'porch');
    assert.match(out, /^name = "porch"$/m);
    assert.match(out, /^laravel-rust-gpio = "0\.4"$/m);
    assert.match(out, /^laravel-pi = "0\.6"$/m);
    assert.doesNotMatch(out, /packages/);
});

test('the learn template keeps the learn feature', () => {
    const manifest = '[package]\nname = "laravel-pi-learn"\n[dependencies]\nlaravel-rust-gpio = "0.4"\nlaravel-pi = { path = "../packages/laravel-pi", features = ["learn"] }\n';
    assert.match(rewriteManifest(manifest, 'x'), /^laravel-pi = \{ version = "0\.6", features = \["learn"\] \}$/m);
    assert.match(
        rewriteManifest(manifest, 'x', '/src/packages'),
        /^laravel-pi = \{ path = "\/src\/packages\/laravel-pi", features = \["learn"\] \}$/m,
    );
});

test('local packages also patch crates.io, so there is one copy of each crate', () => {
    const manifest = '[package]\nname = "x"\n[dependencies]\nlaravel-rust-gpio = "0.2"\nlaravel-pi = "0.2"\n';
    const out = rewriteManifest(manifest, 'x', '/src/packages');
    assert.match(out, /^\[patch\.crates-io\]$/m);
    assert.match(out, /^laravel-rust-gpio = \{ path = "\/src\/packages\/laravel-rust-gpio" \}$/m);
    assert.equal(out.match(/laravel-rust-gpio = \{ path/g).length, 2);
});

test('create() accepts a folder that holds only .git', async () => {
    const { mkdirSync, mkdtempSync, existsSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { create } = await import('../index.js');
    const dir = mkdtempSync(join(tmpdir(), 'clp-clone-'));
    mkdirSync(join(dir, '.git'));
    create({ folder: dir, template: 'skeleton', install: false, git: false, build: false, log: () => {} });
    assert.ok(existsSync(join(dir, 'Cargo.toml')));
});

test('new apps move to the newest patch release of both crates', () => {
    assert.deepEqual(UPDATE_ARGS.slice(0, 1), ['update']);
    assert.ok(UPDATE_ARGS.includes('laravel-pi'));
    assert.ok(UPDATE_ARGS.includes('laravel-rust-gpio'));
});
