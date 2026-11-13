/** Pass / fail / skipped as a proportional bar with the counts under it. */
export function ResultBar({ passed, failed, skipped }: { passed: number; failed: number; skipped: number }) {
    const total = passed + failed + skipped;
    if (!total) return <p className="text-xs text-muted-foreground">No checks recorded.</p>;
    const share = (count: number) => `${(count / total) * 100}%`;
    return (
        <div className="grid gap-1.5">
            <div className="flex h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${passed} passed, ${failed} failed, ${skipped} skipped`}>
                <div className="bg-success" style={{ width: share(passed) }} />
                <div className="bg-destructive" style={{ width: share(failed) }} />
                <div className="bg-muted-foreground/40" style={{ width: share(skipped) }} />
            </div>
            <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                <span className="text-success">{passed} passed</span>
                <span className={failed ? 'text-destructive' : undefined}>{failed} failed</span>
                <span>{skipped} skipped</span>
            </p>
        </div>
    );
}
