// Session storage survives reloads in this tab, but does not share data across sites.
// A hot in-memory Map avoids repeated synchronous JSON.parse and preserves referential equality.
type CacheSlot = { raw: string | null; value: unknown };
const memoryCache = new Map<string, CacheSlot>();

export function readTabCache<T>(key: string, valid: (value: unknown) => value is T): T | null {
    let raw: string | null = null;
    let storageAvailable = true;
    try {
        raw = sessionStorage.getItem(key);
    } catch {
        storageAvailable = false;
    }
    const hit = memoryCache.get(key);
    if (!storageAvailable || hit?.raw === raw) {
        return hit && valid(hit.value) ? hit.value : null;
    }
    if (raw === null) {
        memoryCache.delete(key);
        return null;
    }
    try {
        const value: unknown = JSON.parse(raw);
        memoryCache.set(key, { raw, value });
        return valid(value) ? value : null;
    } catch {
        memoryCache.delete(key);
        return null;
    }
}

export function writeTabCache(key: string, value: unknown, serialized?: string) {
    try {
        const raw = serialized ?? JSON.stringify(value);
        sessionStorage.setItem(key, raw);
        memoryCache.set(key, { raw, value });
    } catch {
        // Storage may be disabled or full; keep hot in-memory entry for this tab.
        // A failed overwrite leaves the previous string on disk. Compare against
        // that string so a later read cannot roll back the newer memory value.
        let previous = memoryCache.get(key)?.raw ?? null;
        try { previous = sessionStorage.getItem(key); } catch { /* unavailable */ }
        memoryCache.set(key, { raw: previous, value });
    }
}

export function clearTabCache(key: string) {
    memoryCache.delete(key);
    try {
        sessionStorage.removeItem(key);
    } catch {
        // A readable but write-protected storage area may still contain the
        // obsolete value. Ignore that string until the next successful write.
        writeTabCache(key, null);
    }
}

let journalHydrated = false;

export function markJournalHydrated() {
    journalHydrated = true;
}

export function canRestoreJournalTab(clientNavigation: boolean) {
    return clientNavigation && typeof window !== 'undefined' && journalHydrated;
}
