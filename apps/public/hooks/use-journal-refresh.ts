'use client';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

const VISIBILITY_MIN_GAP_MS = 15_000;

const onlineSnapshot = () => navigator.onLine;
const serverOnline = () => true;
function subscribeOnline(notify: () => void) {
    window.addEventListener('online', notify);
    window.addEventListener('offline', notify);
    return () => {
        window.removeEventListener('online', notify);
        window.removeEventListener('offline', notify);
    };
}

export function useJournalOnline() {
    return useSyncExternalStore(subscribeOnline, onlineSnapshot, serverOnline);
}

/** Manual refresh is immediate. All refreshes restart the automatic polling window. */
export function useJournalRefresh(refresh: () => void, enabled = true, intervalMs = 60_000) {
    const latest = useRef(refresh);
    const lastTriggered = useRef(0);
    const schedule = useRef<(() => void) | null>(null);
    useEffect(() => { latest.current = refresh; }, [refresh]);
    const run = useCallback(() => {
        lastTriggered.current = Date.now();
        schedule.current?.();
        latest.current();
    }, []);
    useEffect(() => {
        if (!enabled) return;
        let timer: number;
        let reconnectPending = false;
        const available = () => document.visibilityState === 'visible' && navigator.onLine;
        const start = () => {
            window.clearTimeout(timer);
            if (available()) timer = window.setTimeout(onTimer, intervalMs);
        };
        function onTimer() {
            if (available()) run();
        }
        function onChange(event: Event) {
            // A reconnect is independent of the visibility cooldown. Defer it
            // while hidden and consume it exactly once when the tab returns.
            if (event.type === 'online') reconnectPending = true;
            if (available() && (reconnectPending || Date.now() - lastTriggered.current >= VISIBILITY_MIN_GAP_MS)) {
                reconnectPending = false;
                run();
            } else start();
        }
        schedule.current = start;
        start();
        document.addEventListener('visibilitychange', onChange);
        window.addEventListener('online', onChange);
        window.addEventListener('offline', onChange);
        return () => {
            schedule.current = null;
            window.clearTimeout(timer);
            document.removeEventListener('visibilitychange', onChange);
            window.removeEventListener('online', onChange);
            window.removeEventListener('offline', onChange);
        };
    }, [enabled, intervalMs, run]);
    return run;
}
