import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseArgs, piSetupArgs } from '../src/flow.js';

test('--demo means the doorbell template', () => {
    assert.equal(parseArgs(['my-app', '--demo']).template, 'doorbell');
});

test('--template picks a template', () => {
    assert.equal(parseArgs(['my-app', '--template', 'skeleton']).template, 'skeleton');
    assert.equal(parseArgs(['my-app']).template, undefined);
});

test('an unknown template is an error', () => {
    assert.throws(() => parseArgs(['x', '--template', 'robot']), /skeleton, starter, doorbell, learn/);
});

test('the Pi check flags', () => {
    assert.equal(parseArgs(['x', '--no-pi']).pi, false);
    assert.equal(parseArgs(['x', '--pi']).pi, true);
    assert.equal(parseArgs(['x']).pi, undefined);
    assert.equal(parseArgs(['x', '--no-install-compiler']).installCompiler, false);
    assert.equal(parseArgs(['x', '--user', 'ada']).user, 'ada');
});

test('pi:setup gets the answers as flags', () => {
    assert.deepEqual(piSetupArgs({ user: 'ada', installCompiler: false }), [
        'pi:setup',
        '--user',
        'ada',
        '--no-install-compiler',
    ]);
    assert.deepEqual(piSetupArgs({ user: 'ada', installCompiler: true, interactive: false }), [
        '--no-interaction',
        'pi:setup',
        '--user',
        'ada',
        '--install-compiler',
    ]);
});

test('a non-empty folder that is not an app is refused, and nothing is written', async () => {
    const { mkdtempSync, readdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { main } = await import('../src/flow.js');
    const dir = mkdtempSync(join(tmpdir(), 'clp-'));
    writeFileSync(join(dir, 'README.md'), '# notes\n');
    assert.equal(await main([dir, '--no-pi'], { interactive: false }), 1);
    assert.deepEqual(readdirSync(dir), ['README.md']);
});

test('a laravel-rust 0.1 app is refused, and nothing is written', async () => {
    const { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { main } = await import('../src/flow.js');
    const dir = mkdtempSync(join(tmpdir(), 'clp-'));
    const manifest = '[package]\nname = "old"\n\n[dependencies]\nlaravel-rust = "0.1"\n';
    writeFileSync(join(dir, 'Cargo.toml'), manifest);
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'main.rs'), 'fn main() {}\n');
    assert.equal(await main([dir, '--no-pi', '--no-build'], { interactive: false }), 1);
    assert.deepEqual(readdirSync(dir).sort(), ['Cargo.toml', 'src']);
    assert.deepEqual(readdirSync(join(dir, 'src')), ['main.rs']);
    assert.equal(readFileSync(join(dir, 'Cargo.toml'), 'utf8'), manifest);
});

test('a failed build ends with exit code 1', async () => {
    const { chmodSync, mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join, delimiter } = await import('node:path');
    const { main } = await import('../src/flow.js');
    const bin = mkdtempSync(join(tmpdir(), 'clp-bin-'));
    writeFileSync(join(bin, 'cargo'), '#!/bin/sh\n[ "$1" = "--version" ] && { echo "cargo 1.99.0"; exit 0; }\nexit 1\n');
    chmodSync(join(bin, 'cargo'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${path}`;
    try {
        const dir = join(mkdtempSync(join(tmpdir(), 'clp-')), 'app');
        const code = await main([dir, '--template', 'skeleton', '--no-pi', '--no-install', '--no-git'], {
            interactive: false,
        });
        assert.equal(code, 1);
    } finally {
        process.env.PATH = path;
    }
});
