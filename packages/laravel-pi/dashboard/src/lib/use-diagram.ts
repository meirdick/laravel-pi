import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from './api';
import { type Diagram, parseDiagram, sameDiagram } from './diagram';

/** Where the diagram on the Pi came from. */
export type DiagramSource = 'saved' | 'app' | null;

interface Stored {
    diagram: unknown;
    source: DiagramSource;
    app: unknown;
}

function read(value: unknown): Diagram | null {
    if (value == null) return null;
    const parsed = parseDiagram(value);
    return parsed.ok ? parsed.diagram : null;
}

/**
 * The diagram from `GET /api/pi/diagram`, with save and reset.
 *
 * `diagram` is the one the Board page draws. `app` is the app's own
 * `diagram.json`. `differsFromApp` is true when the Pi shows a saved diagram
 * that is not the app's.
 */
export function useDiagram() {
    const [diagram, setDiagram] = useState<Diagram | null>(null);
    const [app, setApp] = useState<Diagram | null>(null);
    const [source, setSource] = useState<DiagramSource>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    /** Keep what the Pi answered. Returns the diagram it shows now. */
    const take = useCallback((stored: Stored): Diagram | null => {
        setSource(stored.source);
        setApp(read(stored.app));
        const shown = stored.diagram == null ? null : parseDiagram(stored.diagram);
        if (shown && !shown.ok) {
            setDiagram(null);
            setError(`The diagram on the Pi cannot be drawn: ${shown.error}`);
            return null;
        }
        setDiagram(shown ? shown.diagram : null);
        setError(null);
        return shown ? shown.diagram : null;
    }, []);

    useEffect(() => {
        api.get<Stored>('/diagram')
            .then(take)
            .catch((err) => setError(errorMessage(err)))
            .finally(() => setLoading(false));
    }, [take]);

    const save = useCallback(async (next: Diagram) => take(await api.post<Stored>('/diagram', next)), [take]);
    const reset = useCallback(async () => take(await api.delete<Stored>('/diagram')), [take]);

    const differsFromApp = source === 'saved' && diagram !== null && (app === null || !sameDiagram(diagram, app));

    return { diagram, app, source, differsFromApp, loading, error, save, reset };
}
