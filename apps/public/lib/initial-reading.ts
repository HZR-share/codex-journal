// A slow database must not hold the entire page shell. The client retries through
// its normal endpoints when initial SSR hydration misses the response budget.
export async function initialReadingWithinBudget<T>(read:Promise<T>, budgetMs = 100):Promise<T|null> {
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
        return await Promise.race([
            read,
            new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),budgetMs);}),
        ]);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// Playwright route fixtures exercise client loading independently of local D1 state.
export function skipInitialJournalReads(headers: Pick<Headers, 'get'>): boolean {
    const host = headers.get('host') ?? '';
    return headers.get('x-journal-ssr-hydrate') === '0'
        && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);
}
