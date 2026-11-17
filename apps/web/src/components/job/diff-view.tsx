import { useEffect, useMemo, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon, CopyIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { toast } from '@/components/app/kit';
import { apiBaseUrl } from '@/lib/api';
import { diffLines, type DiffLineKind } from '@/lib/job-diff';
import { cn } from '@/lib/utils';

const TONE: Record<DiffLineKind, string> = {
    add: 'bg-success/10 text-success',
    del: 'bg-destructive/10 text-destructive',
    hunk: 'bg-info/10 text-info',
    meta: 'text-muted-foreground',
    context: '',
};

/** One unified patch, line by line: the row colour says added or deleted, never the language. */
export function DiffView({ patch, truncated = false }: { patch: string; truncated?: boolean }) {
    const lines = useMemo(() => diffLines(patch), [patch]);
    return (
        <div className="min-w-0 max-w-full overflow-auto rounded-md border bg-muted/20" style={{ maxHeight: 320 }}>
            <pre className="min-w-full font-mono text-[11px] leading-[1.55]">
                {lines.map((line, index) => (
                    <span key={index} className={cn('block whitespace-pre px-2', TONE[line.kind])}>
                        {line.text || ' '}
                    </span>
                ))}
            </pre>
            {truncated ? <p className="border-t px-2 py-1 text-[11px] text-muted-foreground">Patch truncated</p> : null}
        </div>
    );
}

// Patches come from a published commit and never change: a small session cache avoids refetching on prev/next.
const cache = new Map<string, { patch: string; truncated: boolean }>();

/** The patch of one file, fetched the first time it is opened; a missing patch says so rather than guessing. */
export function PatchView({ jobId, path }: { jobId: string; path: string }) {
    const key = `${jobId}\u0000${path}`;
    const [state, setState] = useState<{ key: string; patch?: string; truncated?: boolean; error?: string }>({ key, ...cache.get(key) });
    const [attempt, setAttempt] = useState(0);
    const current = state.key === key ? state : { key, ...cache.get(key) };

    useEffect(() => {
        if (cache.has(key)) return;
        let alive = true;
        fetch(`${apiBaseUrl}/agent-jobs/${jobId}/diff/files?path=${encodeURIComponent(path)}`, { credentials: 'include' })
            .then(async (response) => {
                if (!response.ok) throw new Error(response.status === 404 ? 'No patch for this file (it is not in the published change).' : `Patch failed (${response.status})`);
                return (await response.json()) as { patch: string; truncated: boolean };
            })
            .then((data) => {
                cache.set(key, data);
                if (alive) setState({ key, patch: data.patch, truncated: data.truncated });
            })
            .catch((cause: Error) => alive && setState({ key, error: cause.message }));
        return () => {
            alive = false;
        };
    }, [jobId, path, key, attempt]);

    if (current.patch !== undefined) return <DiffView patch={current.patch} truncated={current.truncated} />;
    if (current.error) {
        return (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/5 px-2 py-1.5 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1">{current.error}</span>
                <Button size="xs" variant="outline" onClick={() => { setState({ key }); setAttempt((value) => value + 1); }}>Retry</Button>
            </div>
        );
    }
    return <p className="rounded-md border px-2 py-1.5 text-xs text-muted-foreground">Loading patch…</p>;
}

/** Prev/next within the file list; disabled at the ends rather than wrapping. */
export function DiffNav({ index, total, onPrev, onNext }: { index: number; total: number; onPrev: () => void; onNext: () => void }) {
    if (total < 2) return null;
    return (
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <span className="tabular-nums">{index + 1} / {total}</span>
            <Button size="icon-sm" variant="ghost" disabled={index <= 0} onClick={onPrev} aria-label="Previous file"><ChevronLeftIcon /></Button>
            <Button size="icon-sm" variant="ghost" disabled={index >= total - 1} onClick={onNext} aria-label="Next file"><ChevronRightIcon /></Button>
        </div>
    );
}

export function CopyPath({ path }: { path: string }) {
    return (
        <Button
            size="icon-sm"
            variant="ghost"
            className="shrink-0"
            aria-label={`Copy ${path}`}
            title="Copy path"
            onClick={(event) => {
                event.stopPropagation();
                void navigator.clipboard?.writeText(path).then(() => toast.success('Path copied'), () => toast.error('Could not copy the path'));
            }}
        >
            <CopyIcon />
        </Button>
    );
}
