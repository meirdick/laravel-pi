import { config } from './config';

/** An error from the API, with the `message` from the JSON body. */
export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly errors?: Record<string, string[]>,
        /** The `message` field of the JSON body, if there was one. */
        readonly bodyMessage?: string,
    ) {
        super(message);
    }
}

type LockListener = () => void;
const lockListeners = new Set<LockListener>();

/** Runs `fn` when the API answers 401, so the app can show Pair. */
export function onLocked(fn: LockListener): () => void {
    lockListeners.add(fn);
    return () => lockListeners.delete(fn);
}

async function request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
        res = await fetch(`${config.api}${path}`, {
            method,
            credentials: 'same-origin',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: body !== undefined ? JSON.stringify(body) : method === 'POST' ? '{}' : undefined,
        });
    } catch {
        throw new ApiError('The Pi did not answer. Check that it is on and on this network.', 0);
    }

    const text = await res.text();
    let data: unknown = null;
    try {
        data = text ? JSON.parse(text) : null;
    } catch {
        data = null;
    }

    if (!res.ok) {
        const json = (data ?? {}) as { message?: string; errors?: Record<string, string[]> };
        if (res.status === 401 && path !== '/pair') {
            lockListeners.forEach((fn) => fn());
        }
        throw new ApiError(
            json.message || `The Pi answered with status ${res.status}.`,
            res.status,
            json.errors,
            json.message,
        );
    }

    return data as T;
}

export const api = {
    get: <T>(path: string) => request<T>('GET', path),
    post: <T = unknown>(path: string, body?: unknown) => request<T>('POST', path, body),
    delete: <T = unknown>(path: string) => request<T>('DELETE', path),
};

export function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
