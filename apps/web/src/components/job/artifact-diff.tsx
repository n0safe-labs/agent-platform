import { useEffect, useState } from 'react';
import { ChevronRightIcon, FileDiffIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { apiBaseUrl } from '@/lib/api';

interface DiffFile {
    path: string;
    status: string;
    additions: number;
    deletions: number;
    binary: boolean;
}

interface DiffStats {
    files: DiffFile[];
    total: number;
    additions: number;
    deletions: number;
    truncated: boolean;
    reason: string | null;
}

/** The change a job produced: per-file stats, and its bounded patch on demand. */
export function ArtifactDiff({ jobId }: { jobId: string }) {
    const [stats, setStats] = useState<DiffStats | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const [patches, setPatches] = useState<Record<string, string>>({});
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let alive = true;
        fetch(`${apiBaseUrl}/agent-jobs/${jobId}/diff`, { credentials: 'include' })
            .then(async (response) => {
                if (!response.ok) throw new Error(`Diff failed (${response.status})`);
                return (await response.json()) as DiffStats;
            })
            .then((data) => alive && setStats(data))
            .catch((cause: Error) => alive && setError(cause.message));
        return () => {
            alive = false;
        };
    }, [jobId]);

    if (error || !stats?.files.length) return null;

    const show = async (path: string) => {
        if (open === path) {
            setOpen(null);
            return;
        }
        setOpen(path);
        if (patches[path]) return;
        try {
            const response = await fetch(`${apiBaseUrl}/agent-jobs/${jobId}/diff/files?path=${encodeURIComponent(path)}`, { credentials: 'include' });
            if (!response.ok) throw new Error(`Patch failed (${response.status})`);
            const data = (await response.json()) as { patch: string; truncated: boolean };
            setPatches((current) => ({ ...current, [path]: data.truncated ? `${data.patch}\n… (truncated)` : data.patch }));
        } catch (cause) {
            setPatches((current) => ({ ...current, [path]: cause instanceof Error ? cause.message : 'Patch unavailable' }));
        }
    };

    return (
        <section className="grid gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground [&_svg]:size-3.5">
                <FileDiffIcon />Changes
                <span className="font-normal normal-case tracking-normal">· {stats.total} file{stats.total === 1 ? '' : 's'} <span className="text-success">+{stats.additions}</span> <span className="text-destructive">−{stats.deletions}</span>{stats.truncated ? ' · patch truncated' : ''}</span>
            </h3>
            <ul className="grid gap-0.5 rounded-md border p-1">
                {stats.files.map((file) => (
                    <li key={file.path}>
                        <button type="button" className="flex w-full min-w-0 items-center gap-2 rounded px-2 py-1 text-left hover:bg-muted/60" onClick={() => void show(file.path)} aria-expanded={open === file.path}>
                            <ChevronRightIcon className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${open === file.path ? 'rotate-90' : ''}`} aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate font-mono text-xs" title={file.path}>{file.path}</span>
                            <Badge variant="outline" className="font-normal">{file.status}</Badge>
                            {file.binary ? <span className="text-xs text-muted-foreground">binary</span> : <span className="shrink-0 text-xs tabular-nums"><span className="text-success">+{file.additions}</span> <span className="text-destructive">−{file.deletions}</span></span>}
                        </button>
                        {open === file.path ? <pre className="mt-1 max-h-80 overflow-auto rounded bg-muted/40 p-2 text-[11px] leading-relaxed">{patches[file.path] ?? 'Loading…'}</pre> : null}
                    </li>
                ))}
            </ul>
        </section>
    );
}
