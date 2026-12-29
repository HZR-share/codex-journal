import { clearTabCache, readTabCache, writeTabCache } from './tab-cache';
// Each namespace stays on its own origin; private response payloads never enter public storage.
const limit = 12;
type Entry = Readonly<{ query: string; value: unknown }>;
// Reports are immutable snapshots. Reuse the encoding only for the same
// entry, so replacing or evicting a page releases its cached representation.
const serializedEntries = new WeakMap<Entry, string>();
const validEntries = (v: unknown): v is Entry[] =>
    Array.isArray(v) && v.length <= limit && v.every(e => e && typeof e.query === 'string' && Object.hasOwn(e, 'value'));

// Hot O(1) lookup index keyed by the cached Entry[] reference from readTabCache.
const entryIndex = new WeakMap<Entry[], Map<string, unknown>>();
const cacheKey = (scope: string) => 'codex-journal:' + scope + ':v1';
export function clearUsageCache(scope: string) {
    clearTabCache(cacheKey(scope));
}

function indexFor(entries: Entry[]): Map<string, unknown> {
    let map = entryIndex.get(entries);
    if (!map) {
        map = new Map(entries.map(e => [e.query, e.value]));
        entryIndex.set(entries, map);
    }
    return map;
}

export function readUsageCache<T>(scope: string, query: string, valid: (v: unknown) => v is T): T | null {
    const entries = readTabCache(cacheKey(scope), validEntries);
    if (!entries) return null;
    const value = indexFor(entries).get(query);
    return valid(value) ? value : null;
}

export function writeUsageCache(scope: string, query: string, value: unknown) {
    const key = cacheKey(scope);
    const entries = readTabCache(key, validEntries) || [];
    // A prefetch and its consumer can finish with the very same object.
    if (entries[0]?.query === query && entries[0].value === value) return;
    const next = [{ query, value }, ...entries.filter(e => e.query !== query)].slice(0, limit);
    // Keep the freshest entry even when large activity pages fill browser storage.
    let raw: string | undefined;
    try {
        // Serialize newest first, stopping as soon as the prefix reaches the budget.
        const parts: string[] = [];
        let length = 2; // brackets
        for (const entry of next) {
            const part = serializedEntries.get(entry) ?? JSON.stringify(entry);
            length += part.length + (parts.length ? 1 : 0);
            if (parts.length && length > 1_000_000) break;
            if (part.length <= 1_000_000) serializedEntries.set(entry, part);
            parts.push(part);
        }
        next.length = parts.length;
        raw = '[' + parts.join(',') + ']';
    } catch {
        raw = undefined;
    }
    writeTabCache(key, next, raw);
}

export type UsageFilters = { source: string; from: string; to: string; preset: string; project: string; model: string; offset: number };
function validRangeDay(day: unknown) {
    if (day === '') return true;
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const time = Date.parse(day);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}
export function validUsageFilters(v: unknown): v is UsageFilters {
    const x = v as UsageFilters | null;
    return !!x && ['all', 'codex', 'antigravity'].includes(x.source) && ['all', '7d', '30d', 'month', 'custom'].includes(x.preset) &&
        validRangeDay(x.from) && validRangeDay(x.to) &&
        typeof x.project === 'string' && typeof x.model === 'string' &&
        Number.isSafeInteger(x.offset) && x.offset >= 0 && x.offset % 30 === 0;
}
