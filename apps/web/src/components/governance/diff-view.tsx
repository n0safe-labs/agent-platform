import { diffCounts, type DiffLine } from '@/lib/governance';

/** Read-only line diff: removed lines in red, added in green, unchanged muted. */
export function DiffView({ lines }: { lines: DiffLine[] }) {
    const counts = diffCounts(lines);
    return (
        <div className="grid gap-2">
            <p className="text-xs text-muted-foreground">
                {counts.added} added · {counts.removed} removed · {counts.same} unchanged
            </p>
            <div className="max-h-96 overflow-auto rounded-md border bg-muted/30 font-mono text-xs">
                {lines.map((line, index) => (
                    <div
                        key={index}
                        className={
                            line.kind === 'add'
                                ? 'bg-success/10 text-success'
                                : line.kind === 'remove'
                                  ? 'bg-destructive/10 text-destructive'
                                  : 'text-muted-foreground'
                        }
                    >
                        <span className="inline-block w-10 select-none px-2 text-right opacity-60">{line.leftLine ?? ''}</span>
                        <span className="inline-block w-10 select-none px-2 text-right opacity-60">{line.rightLine ?? ''}</span>
                        <span className="inline-block w-5 select-none">{line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}</span>
                        <span className="whitespace-pre-wrap break-all">{line.text || ' '}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}
