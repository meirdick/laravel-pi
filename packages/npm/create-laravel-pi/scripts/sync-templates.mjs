// Copy the skeleton, the starter kit, the doorbell demo, and the learn kit into templates/.
// Runs before `npm pack` and `npm publish` (prepack).

import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

import { rewriteManifest } from '../index.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..');
const repo = join(pkg, '..', '..', '..');

const sources = {
    skeleton: join(repo, 'skeleton'),
    starter: join(repo, 'starter-kit'),
    doorbell: join(repo, 'demos', 'doorbell'),
    learn: join(repo, 'learn-kit'),
};

const skipped = [
    'target',
    'node_modules',
    '.env',
    'CLAUDE.md',
    join('.cargo', 'config.local.toml'),
    join('public', 'build'),
    join('public', 'hot'),
    '.vite',
];

const links = [
    [/\]\((\.\.\/)+packages\/laravel-rust-gpio\)/g, '](https://crates.io/crates/laravel-rust-gpio)'],
    [/\]\((\.\.\/)+packages\/laravel-pi\)/g, '](https://crates.io/crates/laravel-pi)'],
    [/\]\((\.\.\/)+demos\/doorbell\)/g, '](https://pi.meirdick.com/docs/doorbell/)'],
    [/\]\((\.\.\/)+starter-kit\)/g, '](https://pi.meirdick.com/docs/installation/)'],
    [/`(\.\.\/)+demos\/doorbell`/g, '`npx create-laravel-pi@latest my-app --demo`'],
    [/`(\.\.\/)+starter-kit`/g, '`npx create-laravel-pi@latest my-app`'],
];

function keep(src, root) {
    const rel = relative(root, src);
    if (rel === '') return true;
    if (skipped.some((s) => rel === s || rel.startsWith(s + sep))) return false;
    if (rel.startsWith('storage' + sep)) {
        // Keep only the folder placeholders.
        return statSync(src).isDirectory() || src.endsWith('.gitignore');
    }
    return true;
}

function walk(dir, fn) {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path, fn);
        else fn(path);
    }
}

for (const [name, source] of Object.entries(sources)) {
    if (!existsSync(source)) throw new Error(`missing ${source}`);
    const target = join(pkg, 'templates', name);
    rmSync(target, { recursive: true, force: true });
    cpSync(source, target, { recursive: true, filter: (src) => keep(src, source) });

    walk(target, (path) => {
        // npm drops .gitignore files from packages; store them as _gitignore.
        if (path.endsWith(`${sep}.gitignore`)) renameSync(path, path.replace(/\.gitignore$/, '_gitignore'));
        if (/(README|AGENTS)\.md$/.test(path)) {
            let text = readFileSync(path, 'utf8');
            for (const [pattern, replacement] of links) text = text.replace(pattern, replacement);
            writeFileSync(path, text);
        }
    });
    // Depend on crates.io, and pin every crate the app uses with a fresh Cargo.lock.
    const manifest = join(target, 'Cargo.toml');
    const text = readFileSync(manifest, 'utf8');
    const crate = text.match(/^name = "(.*)"$/m)[1];
    writeFileSync(manifest, rewriteManifest(text, crate));
    rmSync(join(target, 'Cargo.lock'), { force: true });
    const lock = spawnSync('cargo', ['generate-lockfile', '--quiet'], { cwd: target, stdio: 'inherit' });
    if (lock.status !== 0) throw new Error(`cargo generate-lockfile failed in ${target}`);
    console.log(`templates/${name} <- ${relative(repo, source)}`);
}
