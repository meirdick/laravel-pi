import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';
import { useTitle } from './components/Layout';
import { config, needsPairing } from './lib/config';
import { useDashboard } from './lib/gpio';
import { useRoute } from './lib/router';
import Board from './pages/Board';
import Home from './pages/Home';
import NotFound from './pages/NotFound';
import Pair, { PairNotNeeded } from './pages/Pair';
import Wiring from './pages/Wiring';
import Workbench from './pages/Workbench';

function Loading() {
    useTitle('');
    return (
        <main className="flex min-h-screen items-center justify-center bg-zinc-950 text-sm text-zinc-400">
            <p role="status">Loading {config.name}</p>
        </main>
    );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
    useTitle('Cannot reach the Pi');
    return (
        <main className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 text-zinc-100">
            <div role="alert" className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6">
                <h1 className="text-lg font-semibold text-white">Cannot load the dashboard</h1>
                <p className="mt-1 text-sm text-zinc-400">{message}</p>
                <button
                    type="button"
                    onClick={onRetry}
                    className="mt-5 w-full rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white transition hover:bg-brand-dark"
                >
                    Try again
                </button>
            </div>
        </main>
    );
}

function App() {
    const route = useRoute();

    if (route === 'pair') return needsPairing ? <Pair atPairRoute /> : <PairNotNeeded />;
    if (route === 'not-found') return <NotFound />;
    return <Dashboard route={route} />;
}

function Dashboard({ route }: { route: 'home' | 'board' | 'wiring' | 'workbench' }) {
    const { status, connected, retry, setTelemetry, setDeviceState } = useDashboard();

    if (status.type === 'locked') return <Pair atPairRoute={false} />;
    if (status.type === 'loading') return <Loading />;
    if (status.type === 'error') return <LoadError message={status.message} onRetry={retry} />;

    const { state } = status;
    if (route === 'board') return <Board state={state} connected={connected} setTelemetry={setTelemetry} />;
    if (route === 'wiring') return <Wiring state={state} connected={connected} />;
    if (route === 'workbench') return <Workbench state={state} connected={connected} />;
    return (
        <Home state={state} connected={connected} setTelemetry={setTelemetry} setDeviceState={setDeviceState} />
    );
}

const root = document.getElementById('app');
if (root) {
    createRoot(root).render(
        <StrictMode>
            <App />
        </StrictMode>,
    );
}
