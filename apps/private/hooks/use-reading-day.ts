'use client';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { readJournal } from '../lib/journal-request';
import { readTabCache, writeTabCache } from '../lib/tab-cache';

const MAX_DAY_CACHE = 48;
const FRESH_MS = 15_000;
const MAX_PREFETCHES = 4;

type DayRecord = {
    value: unknown;
    verified: boolean;
    fetchedAt: number;
    revision: number;
    acceptToken: number;
};

type DayState = {
    record: DayRecord | null;
    pending: boolean;
    failedRevision: number | null;
};

type InFlightEntry = {
    promise: Promise<unknown>;
    abort: () => void;
    consumers: number;
    isPrefetch: boolean;
    revision: number;
};

const dayStates = new Map<string, DayState>();
const inFlight = new Map<string, InFlightEntry>();
const listeners = new Map<string, Set<() => void>>();
const tabFallbackCache = new WeakMap<object, DayState>();
const EMPTY_STATE: DayState = { record: null, pending: false, failedRevision: null };
let acceptSeq = 0;

function slotKey(cacheKey: string, day: string, view?: string) {
    return `${cacheKey}\0${view ?? ''}\0${day}`;
}

function readingUrl(day: string, view?: string) {
    return '/api/notes?day=' + day + (view ? '&view=' + view : '');
}

function notify(slot: string) {
    const subs = listeners.get(slot);
    if (!subs) return;
    for (const fn of subs) fn();
}

function promoteSlot(slot: string, next: DayState) {
    if (dayStates.has(slot)) dayStates.delete(slot);
    dayStates.set(slot, next);
}

function touchSlot(slot: string, next: DayState) {
    promoteSlot(slot, next);
    if (dayStates.size > MAX_DAY_CACHE) {
        for (const candidate of dayStates.keys()) {
            if (dayStates.size <= MAX_DAY_CACHE) break;
            if (candidate !== slot && !listeners.get(candidate)?.size) {
                dayStates.delete(candidate);
            }
        }
    }
    notify(slot);
}

function subscribeSlot(slot: string, listener: () => void) {
    let subs = listeners.get(slot);
    if (!subs) {
        subs = new Set();
        listeners.set(slot, subs);
    }
    subs.add(listener);
    return () => {
        subs?.delete(listener);
        if (subs && subs.size === 0) listeners.delete(slot);
    };
}

function fetchReadingDay<T extends { day: string }>(
    day: string,
    valid: (value: unknown) => value is T,
    view: string | undefined,
    revision: number,
    isPrefetch: boolean,
): { promise: Promise<T>; release: () => void } {
    const url = readingUrl(day, view);
    const existing = inFlight.get(url);
    if (existing && existing.revision === revision) {
        if (!isPrefetch) existing.consumers++;
        const release = () => {
            if (isPrefetch) return;
            existing.consumers = Math.max(0, existing.consumers - 1);
            if (existing.consumers === 0 && !existing.isPrefetch && inFlight.get(url) === existing) {
                existing.abort();
                inFlight.delete(url);
            }
        };
        return {
            promise: existing.promise.then(value => {
                if (!valid(value) || value.day !== day) throw new Error('手记日期无效');
                return value;
            }),
            release,
        };
    }

    if (existing && !existing.consumers) existing.abort();
    const controller = new AbortController();
    const entry: InFlightEntry = {
        promise: Promise.resolve(null),
        abort: () => controller.abort(),
        consumers: isPrefetch ? 0 : 1,
        isPrefetch,
        revision,
    };
    const promise = readJournal(url, controller.signal, async response => {
        if (!response.ok) throw new Error('无法读取手记');
        const value: unknown = await response.json();
        if (!valid(value) || value.day !== day) throw new Error('手记日期无效');
        return value;
    }, { cache: 'no-cache' }).finally(() => {
        if (inFlight.get(url) === entry) inFlight.delete(url);
    });
    entry.promise = promise;
    inFlight.set(url, entry);

    const release = () => {
        if (isPrefetch) return;
        entry.consumers = Math.max(0, entry.consumers - 1);
        if (entry.consumers === 0 && !entry.isPrefetch && inFlight.get(url) === entry) {
            entry.abort();
            inFlight.delete(url);
        }
    };
    return { promise, release };
}

/** Warm the per-day in-memory cache with in-flight request deduplication. */
export function prefetchReadingDay<T extends { day: string }>(
    day: string,
    key: string,
    valid: (value: unknown) => value is T,
    view?: string,
    revision = 0,
): Promise<T | null> {
    if (!day) return Promise.resolve(null);
    const slot = slotKey(key, day, view);
    const current = dayStates.get(slot);
    if (
        current?.record &&
        current.record.verified &&
        current.record.revision === revision &&
        Date.now() - current.record.fetchedAt < FRESH_MS &&
        valid(current.record.value) &&
        current.record.value.day === day
    ) {
        promoteSlot(slot, current);
        return Promise.resolve(current.record.value);
    }
    // Drop only speculative work. A selected date bypasses this limit, and
    // anyone can join an already running request even when all slots are full.
    const pending = inFlight.get(readingUrl(day, view));
    if (pending && pending.revision > revision) return Promise.resolve(null);
    // The active reader or original prefetch owns the cache write. A hover
    // must not turn a cancellable foreground read into a background request.
    if (pending?.revision === revision) {
        return pending.promise.then(value => valid(value) && value.day === day ? value : null, () => null);
    }
    if (!pending && inFlight.size >= MAX_PREFETCHES) {
        let background = 0;
        for (const entry of inFlight.values()) {
            if (!entry.consumers && ++background >= MAX_PREFETCHES) return Promise.resolve(null);
        }
    }
    const startToken = current?.record?.acceptToken ?? 0;
    const { promise } = fetchReadingDay(day, valid, view, revision, true);
    return promise.then(
        value => {
            const latest = dayStates.get(slot);
            if ((latest?.record?.acceptToken ?? 0) > startToken || (latest?.record?.revision ?? -1) > revision) {
                return valid(latest?.record?.value) ? latest.record.value : value;
            }
            touchSlot(slot, {
                record: { value, verified: true, fetchedAt: Date.now(), revision, acceptToken: startToken },
                pending: latest?.pending ?? false,
                failedRevision: null,
            });
            return value;
        },
        () => null,
    );
}

// Keep a per-day in-memory LRU cache plus tab-cache persistence for instant day switches.
export function useReadingDay<T extends { day: string }>(
    day: string,
    enabled: boolean,
    revision: number,
    key: string,
    valid: (value: unknown) => value is T,
    view?: string,
    initial: T | null = null,
) {
    const initialRef = useRef(initial);
    const slot = slotKey(key, day, view);

    // Supply the server value only while hydrating. After a cache eviction
    // it must never hide a failed reload or resurrect an outdated note.
    const serverState = useMemo<DayState>(() => enabled && revision === 0 && initial?.day === day
        ? {
            record: { value: initial, verified: true, fetchedAt: 0, revision: 0, acceptToken: 0 },
            pending: false,
            failedRevision: null,
        } : EMPTY_STATE, [enabled, revision, initial, day]);

    const subscribe = useCallback((listener: () => void) => subscribeSlot(slot, listener), [slot]);
    const getSnapshot = useCallback((): DayState => {
        const state = dayStates.get(slot);
        if (state) return state;
        const cached = readTabCache(key, valid);
        if (cached && cached.day === day) {
            let fallback = tabFallbackCache.get(cached);
            if (!fallback) {
                fallback = {
                    record: { value: cached, verified: false, fetchedAt: 0, revision: -1, acceptToken: 0 },
                    pending: false,
                    failedRevision: null,
                };
                tabFallbackCache.set(cached, fallback);
            }
            return fallback;
        }
        return EMPTY_STATE;
    }, [slot, key, day, valid]);
    const getServerSnapshot = useCallback(() => serverState, [serverState]);

    const storeState = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

    const accept = useCallback((value: T, { persist = true, preserveFailure = false } = {}) => {
        const targetSlot = slotKey(key, value.day, view);
        // A save can finish after navigation. Update that day's LRU entry
        // without replacing the tab's currently selected day or history.
        if (persist) writeTabCache(key, value);
        touchSlot(targetSlot, {
            record: { value, verified: true, fetchedAt: Date.now(), revision, acceptToken: ++acceptSeq },
            pending: false,
            failedRevision: preserveFailure ? dayStates.get(targetSlot)?.failedRevision ?? null : null,
        });
    }, [key, view, revision]);

    useEffect(() => {
        const seed = initialRef.current;
        initialRef.current = null;
        if (enabled && revision === 0 && seed?.day === day && valid(seed)) {
            const existing = dayStates.get(slot);
            if (!existing?.record) {
                writeTabCache(key, seed);
                touchSlot(slot, {
                    record: { value: seed, verified: true, fetchedAt: Date.now(), revision: 0, acceptToken: ++acceptSeq },
                    pending: false,
                    failedRevision: null,
                });
                return;
            }
        }
        if (!enabled) return;

        const existing = dayStates.get(slot);
        const existingRecord = existing?.record ?? null;
        if (
            existingRecord &&
            existingRecord.verified &&
            existingRecord.revision === revision &&
            Date.now() - existingRecord.fetchedAt < FRESH_MS &&
            valid(existingRecord.value) &&
            existingRecord.value.day === day
        ) {
            writeTabCache(key, existingRecord.value);
            if (existing?.pending || existing?.failedRevision !== null) {
                touchSlot(slot, { record: existingRecord, pending: false, failedRevision: null });
            } else {
                promoteSlot(slot, existing);
            }
            return;
        }

        // Preserve any existing in-memory or sessionStorage note while refreshing (zero blank flash).
        let baseRecord = existingRecord;
        if (!baseRecord) {
            const cached = readTabCache(key, valid);
            if (cached && cached.day === day) {
                baseRecord = { value: cached, verified: false, fetchedAt: 0, revision: -1, acceptToken: 0 };
            }
        }
        const startToken = baseRecord?.acceptToken ?? 0;
        touchSlot(slot, { record: baseRecord, pending: true, failedRevision: null });

        let cancelled = false;
        const { promise, release } = fetchReadingDay(day, valid, view, revision, false);
        promise.then(
            value => {
                if (cancelled) return;
                const latest = dayStates.get(slot);
                if ((latest?.record?.acceptToken ?? 0) > startToken) return;
                writeTabCache(key, value);
                touchSlot(slot, {
                    record: { value, verified: true, fetchedAt: Date.now(), revision, acceptToken: ++acceptSeq },
                    pending: false,
                    failedRevision: null,
                });
            },
            () => {
                if (cancelled) return;
                const latest = dayStates.get(slot);
                if ((latest?.record?.acceptToken ?? 0) > startToken) return;
                touchSlot(slot, {
                    record: latest?.record ?? baseRecord,
                    pending: false,
                    failedRevision: revision,
                });
            },
        );
        return () => {
            cancelled = true;
            release();
        };
    }, [day, enabled, revision, key, valid, view, slot]);

    const rawValue = storeState.record?.value;
    const validValue = enabled && valid(rawValue) && rawValue.day === day ? rawValue : undefined;
    const verified = !!(validValue && storeState.record?.verified);
    const failed = enabled && storeState.failedRevision === revision;
    const loading = enabled && (storeState.pending || (!validValue && !failed));

    return { value: validValue, verified, failed, loading, accept };
}
