import { useEffect, useState } from 'react';
import { ChevronRightIcon, FileDiffIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { apiBaseUrl } from '@/lib/api';
import { DiffNav, CopyPath, PatchView } from './diff-view';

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

/** The change a job produced: per-file stats, and each file's patch on demand with prev/next. */
export function ArtifactDiff({ jobId }: { jobId: string }) {
    const [stats, setStats] = useState<DiffStats | null>(null);
    const [open, setOpen] = useState<string | null>(null);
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

    const files = stats.files;
    const openIndex = open ? files.findIndex((file) => file.path === open) : -1;
    const move = (delta: -1 | 1) => {
        const next = files[openIndex + delta];
        if (next) setOpen(next.path);
    };

    return (
        <section className="grid min-w-0 gap-2">
            <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground [&_svg]:size-3.5">
                <FileDiffIcon />Changes
                <span className="min-w-0 font-normal normal-case tracking-normal">· {stats.total} file{stats.total === 1 ? '' : 's'} <span className="text-success">+{stats.additions}</span> <span className="text-destructive">−{stats.deletions}</span>{stats.truncated ? ' · patch truncated' : ''}</span>
            </h3>
            <ul className="grid min-w-0 gap-0.5 rounded-md border p-1">
                {files.map((file) => (
                    <li key={file.path}>
                        <div className="flex min-w-0 items-center gap-1">
                            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1 text-left hover:bg-muted/60" onClick={() => setOpen(open === file.path ? null : file.path)} aria-expanded={open === file.path}>
                                <ChevronRightIcon className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${open === file.path ? 'rotate-90' : ''}`} aria-hidden="true" />
                                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={file.path}>{file.path}</span>
                                <Badge variant="outline" className="font-normal">{file.status}</Badge>
                                {file.binary ? <span className="text-xs text-muted-foreground">binary</span> : <span className="shrink-0 text-xs tabular-nums"><span className="text-success">+{file.additions}</span> <span className="text-destructive">−{file.deletions}</span></span>}
                            </button>
                            <CopyPath path={file.path} />
                        </div>
                        {open === file.path ? (
                            <div className="mt-1 grid gap-1">
                                <div className="flex justify-end">
                                    <DiffNav index={openIndex} total={files.length} onPrev={() => move(-1)} onNext={() => move(1)} />
                                </div>
                                <PatchView jobId={jobId} path={file.path} />
                            </div>
                        ) : null}
                    </li>
                ))}
            </ul>
        </section>
    );
}
