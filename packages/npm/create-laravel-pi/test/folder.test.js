import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { folderKind } from '../src/folder.js';

const temp = () => mkdtempSync(join(tmpdir(), 'clp-'));

test('an empty folder is new', () => {
    assert.equal(folderKind(temp()), 'new');
    assert.equal(folderKind(join(temp(), 'missing')), 'new');
});

test('a Laravel for Rust app is existing', () => {
    const dir = temp();
    writeFileSync(join(dir, 'Cargo.toml'), '[dependencies]\nlaravel-rust = { version = "0.2", features = ["database-sqlite"] }\n');
    assert.equal(folderKind(dir), 'existing-app');
});

test('another non-empty folder is refused', () => {
    const dir = temp();
    writeFileSync(join(dir, 'README.md'), '# hi\n');
    assert.equal(folderKind(dir), 'not-empty');
    const rust = temp();
    writeFileSync(join(rust, 'Cargo.toml'), '[dependencies]\nserde = "1"\n');
    assert.equal(folderKind(rust), 'not-empty');
});

test('a fresh clone with only .git is new', async () => {
    const { mkdirSync } = await import('node:fs');
    const dir = temp();
    mkdirSync(join(dir, '.git'));
    assert.equal(folderKind(dir), 'new');
});
