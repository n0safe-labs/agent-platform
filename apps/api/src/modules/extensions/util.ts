/** Rejects with `timed out after <ms>ms` when `work` does not settle in time (the work itself is not cancelled). */
export async function withTimeout<T>(work: Promise<T> | (() => Promise<T> | T), ms: number, label = 'call'): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const promise = typeof work === 'function' ? Promise.resolve().then(work) : work;
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

export function cap(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max)}… [truncated]`;
}
