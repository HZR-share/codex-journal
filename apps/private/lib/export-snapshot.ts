/** Detect changes across export pages; never return a partial file as a complete snapshot. */
export async function exportSnapshot(rows: unknown[], query: URLSearchParams): Promise<string> {
 const filters = Object.fromEntries([...query.entries()].filter(([key]) => !['offset', 'snapshot', 'export'].includes(key)).sort(([a], [b]) => a.localeCompare(b)));
 const bytes = new TextEncoder().encode(JSON.stringify({ filters, rows }));
 const hash = await crypto.subtle.digest('SHA-256', bytes);
 return [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('');
}
export function requireSnapshot(expected: string | null, actual: string) {
 if (expected && expected !== actual) throw Error('用量记录已更新，请重新导出完整范围');
}
