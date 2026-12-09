import { useTitle } from '../components/Layout';
import { Link } from '../lib/router';

export default function NotFound() {
    useTitle('Page not found');
    return (
        <div className="flex min-h-screen items-center justify-center bg-zinc-950 px-6 text-zinc-100">
            <main className="flex flex-col items-center gap-4 text-center">
                <div className="flex items-center gap-4 text-zinc-400">
                    <span className="border-r border-zinc-700 pr-4 text-lg font-medium text-white">404</span>
                    <h1 className="text-sm">This page does not exist.</h1>
                </div>
                <Link to="" className="text-sm font-medium text-brand hover:underline">
                    Go to the dashboard
                </Link>
            </main>
        </div>
    );
}
