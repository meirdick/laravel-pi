import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from './api';
import { type Diagram, parseDiagram, sameDiagram } from './diagram';

/** Where the diagram on the Pi came from. */
export type DiagramSource = 'saved' | 'app' | null;

/** The course lesson open now, from laravel-pi 0.6.2 with the `learn` feature. */
export interface OpenLesson {
    title: string;
    url: string;
    diagram: Diagram | null;
}

interface Stored {
    diagram: unknown;
    source: DiagramSource;
    app: unknown;
    lesson?: { title: string; url: string; diagram: unknown } | null;
}

/** How often to ask which lesson is open, so the Board page follows the course. */
const LESSON_EVERY_MS = 3000;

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
    const [lesson, setLesson] = useState<OpenLesson | null>(null);
    const lessonKey = useRef('');

    const takeLesson = useCallback((stored: Stored) => {
        const next = stored.lesson ?? null;
        const key = next ? `${next.url}|${JSON.stringify(next.diagram)}` : '';
        if (key === lessonKey.current) return;
        lessonKey.current = key;
        setLesson(next && { title: next.title, url: next.url, diagram: read(next.diagram) });
    }, []);

    /** Keep what the Pi answered. Returns the diagram it shows now. */
    const take = useCallback((stored: Stored): Diagram | null => {
        takeLesson(stored);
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
    }, [takeLesson]);

    useEffect(() => {
        api.get<Stored>('/diagram')
            .then(take)
            .catch((err) => setError(errorMessage(err)))
            .finally(() => setLoading(false));
        // Follow the course: the open lesson changes as the learner moves through it.
        const timer = window.setInterval(() => {
            if (document.visibilityState === 'visible') api.get<Stored>('/diagram').then(takeLesson).catch(() => {});
        }, LESSON_EVERY_MS);
        return () => window.clearInterval(timer);
    }, [take, takeLesson]);

    const save = useCallback(async (next: Diagram) => take(await api.post<Stored>('/diagram', next)), [take]);
    const reset = useCallback(async () => take(await api.delete<Stored>('/diagram')), [take]);

    const differsFromApp = source === 'saved' && diagram !== null && (app === null || !sameDiagram(diagram, app));

    return { diagram, app, source, differsFromApp, lesson, loading, error, save, reset };
}
