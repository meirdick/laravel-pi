import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs as parseNodeArgs } from 'node:util';

import * as p from '@clack/prompts';

import { create, versions } from '../index.js';
import {
    addedLines,
    addEnvKeys,
    addHardwareModule,
    addProviders,
    frameworkVersion,
    hardwareRs,
    hasPi,
    providerLines,
    supported,
} from './existing.js';
import { folderKind } from './folder.js';
import { checkTools } from './tools.js';

export const templates = {
    starter: 'Starter kit (an LED and a button)',
    skeleton: 'Skeleton (no parts, the dashboard only)',
    doorbell: 'Doorbell demo (a button, a chime, two relays)',
    learn: 'Learn (the course at learn.pi.meirdick.com, connected to your app)',
};

export const usage = `Create a Laravel Pi app, or add Laravel Pi to a Laravel for Rust app.

Usage:
  npx create-laravel-pi@latest [folder] [options]

  With no folder, it asks for one. "." is this folder.

Options:
  --template <name>        skeleton, starter, doorbell, or learn (default: ask, or starter)
  --demo                   Same as --template doorbell
  --pi / --no-pi           Look for a Raspberry Pi after the build (default: ask, or no)
  --user <name>            Your user name on the Pi
  --install-compiler       Install the cross-compiler if it is missing
  --no-install-compiler    Do not install the cross-compiler
  --no-install             Do not run npm install
  --no-git                 Do not run git init
  --no-build               Do not build the app or create its database
  -h, --help               Show this help
`;

/** Read the command line. Throws on an unknown template. */
export function parseArgs(argv) {
    const { values, positionals } = parseNodeArgs({
        args: argv,
        allowPositionals: true,
        allowNegative: true,
        options: {
            template: { type: 'string' },
            demo: { type: 'boolean' },
            pi: { type: 'boolean' },
            user: { type: 'string' },
            'install-compiler': { type: 'boolean' },
            install: { type: 'boolean', default: true },
            git: { type: 'boolean', default: true },
            build: { type: 'boolean', default: true },
            packages: { type: 'string' },
            help: { type: 'boolean', short: 'h', default: false },
        },
    });
    const template = values.demo ? 'doorbell' : values.template;
    if (template !== undefined && !(template in templates)) {
        throw new Error(`unknown template "${template}". Use one of: skeleton, starter, doorbell, learn.`);
    }
    return {
        folder: positionals[0],
        template,
        pi: values.pi,
        user: values.user,
        installCompiler: values['install-compiler'],
        install: values.install,
        git: values.git,
        build: values.build,
        packages: values.packages,
        help: values.help,
    };
}

/** The `pi:setup` command line for the answers given before the build. */
export function piSetupArgs({ user, installCompiler, interactive = true }) {
    const args = interactive ? [] : ['--no-interaction'];
    args.push('pi:setup');
    if (user) args.push('--user', user);
    if (installCompiler === true) args.push('--install-compiler');
    if (installCompiler === false) args.push('--no-install-compiler');
    return args;
}

/** `true` on a Raspberry Pi. */
export function isRaspberryPi() {
    try {
        return readFileSync('/proc/device-tree/model', 'utf8').startsWith('Raspberry Pi');
    } catch {
        return false;
    }
}

/** Ctrl+C at a question. Every question comes before the first write. */
export class Cancelled extends Error {
    constructor() {
        super('Stopped. Nothing was written.');
    }
}

function answer(value) {
    if (p.isCancel(value)) throw new Cancelled();
    return value;
}

function envValue(folder, key) {
    const path = resolve(folder, '.env');
    if (!existsSync(path)) return '';
    const line = readFileSync(path, 'utf8').match(new RegExp(`^${key}=(.*)$`, 'm'));
    return line ? line[1].trim() : '';
}

/** The whole guided flow. Returns the exit code. */
export async function main(argv, options = {}) {
    try {
        return await flow(argv, options);
    } catch (error) {
        if (error instanceof Cancelled) {
            p.cancel(error.message);
            return 1;
        }
        throw error;
    }
}

async function flow(argv, { interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY) } = {}) {
    let args;
    try {
        args = parseArgs(argv);
    } catch (error) {
        console.error(`${error.message}\n\n${usage}`);
        return 1;
    }
    if (args.help) {
        console.log(usage);
        return 0;
    }

    p.intro('Laravel Pi');

    // 1. Folder.
    let folder = args.folder;
    if (!folder) {
        if (!interactive) {
            p.log.error('Give a folder name: npx create-laravel-pi@latest my-app');
            return 1;
        }
        folder = answer(
            await p.text({ message: 'Where should the app go?', placeholder: 'my-app', defaultValue: 'my-app' }),
        );
    }
    const target = resolve(folder);
    const shown = relative(process.cwd(), target) || '.';

    // 2. Tools.
    const tools = checkTools();
    for (const item of tools.missing) {
        const line = `${item.name} is missing. Install: ${item.install}`;
        if (item.required) p.log.error(line);
        else p.log.warn(line);
    }
    if (!tools.ok) {
        p.outro('Install the tools above, then run this command again. Nothing was written.');
        return 1;
    }
    const hasLaravel = !tools.missing.some((m) => m.name === 'the Laravel CLI');

    // 3. Where.
    const kind = folderKind(target);
    if (kind === 'not-empty') {
        p.log.error(`${shown} is not empty and is not a Laravel for Rust app. Pick a new folder name.`);
        return 1;
    }
    const existing = kind === 'existing-app';
    let manifest = '';
    if (existing) {
        manifest = readFileSync(join(target, 'Cargo.toml'), 'utf8');
        const version = frameworkVersion(manifest);
        if (!supported(version)) {
            p.log.error(
                `This app uses laravel-rust ${version ?? '(unknown)'}. Laravel Pi needs laravel-rust 0.2. Nothing was written.`,
            );
            return 1;
        }
        p.log.info(
            hasPi(manifest)
                ? 'This app already has Laravel Pi. It is built, then the Pi check runs.'
                : 'This is a Laravel for Rust app. Laravel Pi is added to it.',
        );
    }

    // 4. Template.
    let template = args.template;
    if (!template && !existing) {
        template = interactive
            ? answer(
                  await p.select({
                      message: 'Which app?',
                      initialValue: 'starter',
                      options: Object.entries(templates).map(([value, label]) => ({ value, label })),
                  }),
              )
            : 'starter';
    }

    // 5. The Pi questions, all before the build.
    const onPi = isRaspberryPi();
    let pi = args.pi;
    if (onPi) {
        pi = false;
        p.log.info('This computer is a Raspberry Pi. The app uses its real pins here.');
    } else if (pi === undefined) {
        pi =
            interactive &&
            answer(await p.confirm({ message: 'Look for a Raspberry Pi on this network after the build?', initialValue: true }));
    }
    if (pi && !args.build) {
        p.log.warn('--no-build skips the Pi check. Run `laravel pi:setup` after the build.');
        pi = false;
    }
    let user = args.user;
    let installCompiler = args.installCompiler;
    if (pi) {
        const me = userInfo().username;
        if (!user) {
            user = interactive
                ? answer(await p.text({ message: 'Your user name on the Pi', placeholder: me, defaultValue: me }))
                : me;
        }
        if (installCompiler === undefined) {
            installCompiler = interactive
                ? answer(
                      await p.confirm({
                          message: 'Install the cross-compiler (cargo-zigbuild and zig) if it is missing?',
                          initialValue: true,
                      }),
                  )
                : false;
        }
    }

    // 6. Scaffold and build, or add to the app.
    let result;
    try {
        result = existing
            ? await addToApp(target, manifest, { args, interactive })
            : create({
                  folder: target,
                  template,
                  install: args.install,
                  git: args.git,
                  build: args.build,
                  packages: args.packages,
                  log: (line) => p.log.step(line),
              });
    } catch (error) {
        p.log.error(error.message);
        return 1;
    }
    if (!result) return 1;

    // 7. The Pi check.
    if (pi && result.built && result.registered === false) {
        p.log.warn('The providers are not in src/app.rs yet, so the Pi check is skipped. Add them, then run: laravel pi:setup');
    } else if (pi && result.built) {
        p.log.step('Looking for a Raspberry Pi');
        spawnSync('cargo', ['run', '--quiet', '--', ...piSetupArgs({ user, installCompiler, interactive })], {
            cwd: target,
            stdio: 'inherit',
        });
    }

    // 8. Summary, in journey order.
    const cmd = (command) => (hasLaravel ? `laravel ${command}` : `cargo run -- ${command}`);
    const host = envValue(target, 'PI_HOST');
    const next = shown === '.' ? [] : [[`cd ${shown}`, '']];
    const failed = args.build && !result.built;
    if (!result.built) {
        next.push(existing ? ['cargo build', 'build the app'] : [cmd('migrate'), 'build and create the database']);
    }
    next.push([
        hasLaravel ? 'laravel dev' : 'npm run dev',
        `${onPi ? 'real pins' : 'simulated pins'}, http://localhost:8000`,
    ]);
    if (!onPi) {
        if (!host) next.push([cmd('pi:setup'), 'find your Pi, save PI_HOST']);
        next.push([cmd('pi:deploy'), 'put the app on the Pi']);
    }
    const width = Math.max(...next.map(([command]) => command.length)) + 2;
    const lines = next.map(([command, note]) => (note ? `${command.padEnd(width)}# ${note}` : command));
    const done = [
        existing ? 'Laravel Pi is in your app.' : `${result.title} is ready (${templates[template].split(' (')[0].toLowerCase()}).`,
    ];
    if (host) done.push(`Pi: ${host}`);
    else if (!onPi) done.push('No Pi set. The app uses simulated pins on this computer.');
    p.note(lines.join('\n'), 'Next');
    if (failed) {
        p.outro('The build failed. Fix the error above, then run the commands above.\nDocs: https://pi.meirdick.com/docs/');
        return 1;
    }
    p.outro(`${done.join('\n')}\nDocs: https://pi.meirdick.com/docs/`);
    return 0;
}

function run(command, args, cwd) {
    return spawnSync(command, args, { cwd, stdio: 'inherit' }).status === 0;
}

async function confirmWrite() {
    return answer(await p.confirm({ message: 'Write this change to src/app.rs?', initialValue: true }));
}

/**
 * Add Laravel Pi to a Laravel for Rust 0.2 app. Returns `{ built, registered }`, or `null` when it stopped.
 * The only question (write src/app.rs?) comes before the first write.
 */
export async function addToApp(target, manifest, { args, interactive, confirm = confirmWrite }) {
    const build = () => {
        if (!args.build) return false;
        p.log.step('Building the app. This can take a few minutes.');
        const ok = run('cargo', ['build', '--quiet'], target);
        if (!ok) p.log.error('The build failed. Fix the error above, then run: cargo build');
        return ok;
    };
    if (hasPi(manifest)) return { built: build(), registered: true, title: '' };

    // Decide everything first.
    const appPath = join(target, 'src', 'app.rs');
    const appRs = existsSync(appPath) ? readFileSync(appPath, 'utf8') : '';
    const change = addProviders(appRs);
    let write = false;
    if (!change.placed) {
        p.note(providerLines, 'Add these lines to src/app.rs');
    } else if (change.changed) {
        p.note(
            addedLines(appRs, change.text)
                .map((line) => `+ ${line}`)
                .join('\n'),
            'The change to src/app.rs',
        );
        write = interactive ? await confirm() : true;
        if (!write) p.note(providerLines, 'Add these lines to src/app.rs yourself');
    }
    const registered = change.placed && (write || !change.changed);

    // Then write.
    p.log.step('Adding laravel-rust-gpio and laravel-pi');
    const crates = Object.entries(versions);
    const ok = args.packages
        ? crates.every(([crate]) => run('cargo', ['add', '--path', join(resolve(args.packages), crate)], target))
        : run('cargo', ['add', ...crates.map(([crate, version]) => `${crate}@${version}`)], target);
    if (!ok) {
        p.log.error('cargo add failed. See the error above.');
        return null;
    }
    if (args.packages) {
        // Local crates depend on each other through crates.io: patch it, or Cargo builds two copies.
        const path = join(target, 'Cargo.toml');
        const patches = crates.map(([crate]) => `${crate} = { path = ${JSON.stringify(join(resolve(args.packages), crate))} }`);
        writeFileSync(path, `${readFileSync(path, 'utf8').trimEnd()}\n\n[patch.crates-io]\n${patches.join('\n')}\n`);
    }
    if (change.needsHardware || !change.placed) {
        const hardware = join(target, 'src', 'hardware.rs');
        if (!existsSync(hardware)) {
            writeFileSync(hardware, hardwareRs);
            p.log.step('Wrote src/hardware.rs: declare your parts there.');
        }
        const lib = join(target, 'src', 'lib.rs');
        if (existsSync(lib)) {
            const before = readFileSync(lib, 'utf8');
            const after = addHardwareModule(before);
            if (after !== before) writeFileSync(lib, after);
        }
    }
    if (write) writeFileSync(appPath, change.text);
    for (const name of ['.env.example', '.env']) {
        const path = join(target, name);
        if (existsSync(path)) writeFileSync(path, addEnvKeys(readFileSync(path, 'utf8')));
    }
    return { built: build(), registered, title: '' };
}
