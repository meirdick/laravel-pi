import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What is in the target folder.
 * - `new`: missing or empty. Create an app.
 * - `existing-app`: a Laravel for Rust app. Add Laravel Pi to it.
 * - `not-empty`: anything else. Stop.
 *
 * @returns {'new' | 'existing-app' | 'not-empty'}
 */
export function folderKind(path) {
    if (!existsSync(path) || readdirSync(path).every((name) => name === '.git')) return 'new';
    const manifest = join(path, 'Cargo.toml');
    if (existsSync(manifest) && /^laravel-rust\s*=/m.test(readFileSync(manifest, 'utf8'))) return 'existing-app';
    return 'not-empty';
}
