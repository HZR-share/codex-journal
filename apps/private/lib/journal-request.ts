// A page change cancels quietly. A deadline must reach the caller's normal
// error path, including when the headers arrived but the body is stalled.
export async function readJournal<T>(
    path: string,
    signal: AbortSignal | undefined,
    decode: (response: Response) => Promise<T>,
    options: Pick<RequestInit, 'cache' | 'headers'> = {},
): Promise<T> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, 15_000);
    try {
        const response = await fetch(path, { cache: 'no-store', ...options, signal: controller.signal });
        return await decode(response);
    } catch (error) {
        if (controller.signal.aborted && !signal?.aborted) {
            throw Error('读取超时，请稍后重试。');
        }
        throw error;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
    }
}
