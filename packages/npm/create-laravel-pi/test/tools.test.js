import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkTools } from '../src/tools.js';

/** A fake spawnSync: the commands in `fail` exit 1, the rest print `out`. */
function fake(fail = [], out = {}) {
    return (command) => (fail.includes(command) ? { status: 1, stdout: '' } : { status: 0, stdout: out[command] ?? `${command} 1.0` });
}

const laravel = { laravel: 'Laravel CLI 0.5.1' };

test('all tools present', () => {
    const result = checkTools(fake([], laravel), '22.18.0');
    assert.equal(result.ok, true);
    assert.deepEqual(result.missing, []);
});

test('missing cargo stops the flow', () => {
    const result = checkTools(fake(['cargo'], laravel), '22.18.0');
    assert.equal(result.ok, false);
    assert.equal(result.missing[0].name, 'Rust');
    assert.equal(result.missing[0].required, true);
});

test('an old Node stops the flow', () => {
    const result = checkTools(fake([], laravel), '20.11.0');
    assert.equal(result.ok, false);
    assert.equal(result.missing[0].name, 'Node 22.18 or newer');
});

test('a missing Laravel CLI only warns', () => {
    const result = checkTools(fake(['laravel']), '22.18.0');
    assert.equal(result.ok, true);
    assert.equal(result.missing[0].name, 'the Laravel CLI');
    assert.equal(result.missing[0].required, false);
});

test('the PHP Laravel installer is not the Laravel CLI', () => {
    const result = checkTools(fake([], { laravel: 'Laravel Installer 5.14.0' }), '22.18.0');
    assert.equal(result.missing[0].name, 'the Laravel CLI');
});

test('missing ssh and rsync only warn', () => {
    const result = checkTools(fake(['ssh', 'rsync'], laravel), '22.18.0');
    assert.equal(result.ok, true);
    assert.deepEqual(result.missing.map((m) => m.name), ['ssh', 'rsync']);
});
