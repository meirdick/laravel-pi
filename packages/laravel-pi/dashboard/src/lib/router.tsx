import { type AnchorHTMLAttributes, type MouseEvent, useSyncExternalStore } from 'react';
import { config } from './config';

export type Route = 'home' | 'board' | 'wiring' | 'workbench' | 'pair' | 'not-found';

const ROUTES: Record<string, Route> = {
    '': 'home',
    '/board': 'board',
    '/wiring': 'wiring',
    '/workbench': 'workbench',
    '/pair': 'pair',
};

const listeners = new Set<() => void>();

function subscribe(fn: () => void) {
    listeners.add(fn);
    window.addEventListener('popstate', fn);
    return () => {
        listeners.delete(fn);
        window.removeEventListener('popstate', fn);
    };
}

function currentPath(): string {
    return window.location.pathname;
}

/** Path relative to `config.base`, without a trailing slash. `null` if outside the base. */
export function relativePath(pathname: string): string | null {
    const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    if (config.base === '/' || config.base === '') return path === '/' ? '' : path;
    if (path === config.base) return '';
    if (path.startsWith(`${config.base}/`)) return path.slice(config.base.length);
    return null;
}

export function routeFor(pathname: string): Route {
    const rel = relativePath(pathname);
    return rel !== null && rel in ROUTES ? ROUTES[rel] : 'not-found';
}

export function href(to: string): string {
    if (config.base === '/' || config.base === '') return to || '/';
    return `${config.base}${to}`;
}

export function navigate(to: string) {
    const url = href(to);
    if (url !== window.location.pathname) {
        window.history.pushState(null, '', url);
        window.scrollTo(0, 0);
    }
    listeners.forEach((fn) => fn());
}

export function useRoute(): Route {
    const path = useSyncExternalStore(subscribe, currentPath);
    return routeFor(path);
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { to: string };

/** A link inside the dashboard. `to` is relative to the base, such as `/board`. */
export function Link({ to, onClick, ...rest }: LinkProps) {
    function handle(e: MouseEvent<HTMLAnchorElement>) {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
    }
    return <a href={href(to)} onClick={handle} {...rest} />;
}
