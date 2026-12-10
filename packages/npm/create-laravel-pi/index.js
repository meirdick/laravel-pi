import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const templates = join(dirname(fileURLToPath(import.meta.url)), 'templates');

/** Crate versions the new app depends on. */
export const versions = {
    'laravel-rust-gpio': '0.4',
    'laravel-pi': '0.6',
};

/** "my-app" -> "my-app" (a valid Cargo package name). */
export const UPDATE_ARGS = ['update', '--quiet', '-p', 'laravel-pi', '-p', 'laravel-rust-gpio'];

export function crateName(folder) {
    let name = basename(folder)
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^[-_]+|[-_]+$/g, '');
    if (!name) name = 'laravel-pi-app';
    if (/^[0-9]/.test(name)) name = `app-${name}`;
    return name;
}

/** "my-app" -> "My App" (APP_NAME). */
export function appName(folder) {
    return basename(folder)
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map((word) => word[0].toUpperCase() + word.slice(1))
        .join(' ');
}

/** Rewrite the template's Cargo.toml for the new app. */
export function rewriteManifest(text, name, packages) {
    text = text.replace(/^name = ".*"$/m, `name = "${name}"`);
    for (const [crate, version] of Object.entries(versions)) {
        text = text.replace(new RegExp(`^${crate} = .*$`, 'm'), (line) => {
            // Keep the template's features, such as laravel-pi's `learn`.
            const features = line.match(/features = \[[^\]]*\]/)?.[0];
            const source = packages ? `path = ${JSON.stringify(join(packages, crate))}` : `version = "${version}"`;
            if (features) return `${crate} = { ${source}, ${features} }`;
            return packages ? `${crate} = { ${source} }` : `${crate} = "${version}"`;
        });
    }
    if (packages) {
        // Local crates depend on each other through crates.io: patch it, or Cargo builds two copies.
        const patches = Object.keys(versions).map((crate) => `${crate} = { path = ${JSON.stringify(join(packages, crate))} }`);
        text = `${text.trimEnd()}\n\n[patch.crates-io]\n${patches.join('\n')}\n`;
    }
    return text;
}

function walk(dir, fn) {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path, fn);
        else fn(path);
    }
}

function run(command, args, cwd) {
    return spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' }).status === 0;
}

function has(command) {
    return spawnSync(command, ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' }).status === 0;
}

/**
 * Create a new Laravel Pi app.
 *
 * @param {object} options
 * @param {string} options.folder   Where to create the app.
 * @param {'skeleton'|'starter'|'doorbell'|'learn'} [options.template] Which app (default starter).
 * @param {boolean} [options.demo]  Same as template 'doorbell'.
 * @param {boolean} [options.install] Run `npm install` (default true).
 * @param {boolean} [options.git]   Run `git init` (default true).
 * @param {boolean} [options.build] Build the app and create its database (default true).
 * @param {string} [options.packages] Use local crates from this folder instead of crates.io.
 */
export function create({
    folder,
    template,
    demo = false,
    install = true,
    git = true,
    build = true,
    packages,
    log = console.log,
}) {
    const target = resolve(folder);
    if (existsSync(target) && readdirSync(target).some((entry) => entry !== '.git')) {
        throw new Error(`${folder} exists and is not empty. Pick a new folder name.`);
    }
    const which = template ?? (demo ? 'doorbell' : 'starter');
    const source = join(templates, which);
    if (!existsSync(source)) throw new Error(`template not found: ${source}`);

    const name = crateName(target);
    const title = appName(target);
    log(`Creating ${title} in ${target} (${which})`);
    cpSync(source, target, { recursive: true });

    walk(target, (path) => {
        if (path.endsWith('_gitignore')) renameSync(path, path.replace(/_gitignore$/, '.gitignore'));
    });

    const manifest = join(target, 'Cargo.toml');
    writeFileSync(manifest, rewriteManifest(readFileSync(manifest, 'utf8'), name, packages && resolve(packages)));

    const env = join(target, '.env.example');
    if (existsSync(env)) {
        const example = readFileSync(env, 'utf8').replace(/^APP_NAME=.*$/m, `APP_NAME="${title.replace(/"/g, '')}"`);
        writeFileSync(env, example);
        const key = `base64:${randomBytes(32).toString('base64')}`;
        writeFileSync(join(target, '.env'), example.replace(/^APP_KEY=.*$/m, `APP_KEY=${key}`));
    }
    const pkg = join(target, 'package.json');
    if (existsSync(pkg)) {
        const json = JSON.parse(readFileSync(pkg, 'utf8'));
        json.name = name;
        writeFileSync(pkg, JSON.stringify(json, null, 4) + '\n');
    }
    writeFileSync(join(target, 'CLAUDE.md'), '@AGENTS.md\n');

    if (git && has('git') && !existsSync(join(target, '.git'))) {
        spawnSync('git', ['init', '-q'], { cwd: target, stdio: 'ignore' });
    }
    if (install) {
        log('Installing npm packages');
        if (!run('npm', ['install', '--no-fund', '--no-audit'], target)) {
            log('npm install failed. Run it again in the app folder.');
        }
    }

    // The template's Cargo.lock pins the crate versions of the npm release.
    // Move to the newest patch release, so a crate fix needs no npm release.
    if (!packages && has('cargo')) {
        log('Getting the newest patch releases of laravel-pi and laravel-rust-gpio');
        if (!run('cargo', UPDATE_ARGS, target)) {
            log('cargo update failed. The app uses the versions in Cargo.lock. Run it later: cargo update');
        }
    }

    let built = false;
    if (build && has('cargo')) {
        log('Building the app and creating its database. The first build takes a few minutes.');
        built = run('cargo', ['run', '--quiet', '--', 'migrate'], target);
        if (!built) log('The build failed. Fix the error above, then run: laravel migrate');
    }
    return { target, name, title, template: which, built };
}
