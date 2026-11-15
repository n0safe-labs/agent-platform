import { useState } from 'react';
import { FileDiffIcon, FolderTreeIcon, LockIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { CodeBlock, Markdown } from '@/components/assistant/markdown';
import { HtmlFrame } from '@/components/session/html-frame';
import type { Artifact } from '@/lib/artifacts';
import { cn } from '@/lib/utils';

export type WorkspaceFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';

export interface WorkspaceFile {
    /** Path relative to the workspace root, e.g. `src/app.ts`. */
    path: string;
    status: WorkspaceFileStatus;
    additions?: number;
    deletions?: number;
}

export interface WorkspaceDiff {
    path: string;
    /** The diff as the backend supplied it; never generated from guesses. */
    text: string;
}

export interface WorkspacePaneProps {
    files?: readonly WorkspaceFile[];
    diffs?: readonly WorkspaceDiff[];
    /** An artifact of the job, shown read-only. */
    artifact?: Artifact | null;
    title?: string;
    className?: string;
}

const STATUS_LABEL: Record<WorkspaceFileStatus, string> = {
    added: 'Added',
    modified: 'Modified',
    deleted: 'Deleted',
    renamed: 'Renamed',
    untracked: 'Untracked',
};

const STATUS_CLASS: Record<WorkspaceFileStatus, string> = {
    added: 'border-success/40 text-success',
    modified: 'border-warning/40 text-warning',
    deleted: 'border-destructive/40 text-destructive',
    renamed: 'border-info/40 text-info',
    untracked: 'text-muted-foreground',
};

const directoryOf = (path: string): string => {
    const cut = path.lastIndexOf('/');
    return cut > 0 ? path.slice(0, cut) : '';
};

/**
 * A read-only workspace surface for job pages: the files, diffs and artifact the backend supplies.
 * It invents nothing; without data it says what is missing.
 */
export function WorkspacePane({ files = [], diffs = [], artifact = null, title = 'Workspace', className }: WorkspacePaneProps) {
    const [selected, setSelected] = useState<string | null>(null);
    const chosen = selected ?? files[0]?.path ?? diffs[0]?.path ?? null;
    const diff = diffs.find((entry) => entry.path === chosen) ?? null;
    const directories = new Map<string, WorkspaceFile[]>();
    for (const file of files) {
        const directory = directoryOf(file.path);
        directories.set(directory, [...(directories.get(directory) ?? []), file]);
    }
    const empty = !files.length && !diffs.length && !artifact;

    return (
        <section className={cn('flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card', className)} aria-label={title}>
            <header className="flex items-center gap-2 border-b px-3 py-2">
                <FolderTreeIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
                <Badge variant="secondary" className="gap-1 font-normal"><LockIcon className="size-3" aria-hidden="true" />Read-only</Badge>
            </header>

            {empty ? (
                <div className="grid flex-1 place-items-center p-6 text-center">
                    <div className="max-w-sm">
                        <FileDiffIcon className="mx-auto size-6 text-muted-foreground" aria-hidden="true" />
                        <p className="mt-2 text-sm font-medium">No workspace data yet</p>
                        <p className="mt-1 text-xs text-muted-foreground">Live files, diffs and artifacts need the job workspace backend. This pane only renders what that API supplies.</p>
                    </div>
                </div>
            ) : (
                <div className="grid min-h-0 flex-1 md:grid-cols-[15rem_minmax(0,1fr)]">
                    <nav className="min-h-0 overflow-auto border-b md:border-r md:border-b-0" aria-label={`${title} files`}>
                        {files.length ? (
                            [...directories].map(([directory, entries]) => (
                                <section key={directory || '/'} className="p-1.5">
                                    <h3 className="px-1.5 py-1 font-mono text-[11px] text-muted-foreground">{directory || '/'}</h3>
                                    <ul>
                                        {entries.map((file) => (
                                            <li key={file.path}>
                                                <button
                                                    type="button"
                                                    aria-current={file.path === chosen ? 'true' : undefined}
                                                    className={cn('flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left font-mono text-xs transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none', file.path === chosen && 'bg-muted')}
                                                    onClick={() => setSelected(file.path)}
                                                >
                                                    <span className="min-w-0 flex-1 truncate" title={file.path}>{file.path.slice(directory ? directory.length + 1 : 0)}</span>
                                                    {typeof file.additions === 'number' ? <span className="text-success">+{file.additions}</span> : null}
                                                    {typeof file.deletions === 'number' ? <span className="text-destructive">−{file.deletions}</span> : null}
                                                    <Badge variant="outline" className={cn('shrink-0 px-1 py-0 text-[10px] font-normal', STATUS_CLASS[file.status])}>{STATUS_LABEL[file.status]}</Badge>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            ))
                        ) : diffs.length ? (
                            <section className="p-1.5">
                                <h3 className="px-1.5 py-1 font-mono text-[11px] text-muted-foreground">Changed files</h3>
                                <ul>
                                    {diffs.map((entry) => (
                                        <li key={entry.path}>
                                            <button
                                                type="button"
                                                aria-current={entry.path === chosen ? 'true' : undefined}
                                                className={cn('w-full truncate rounded px-1.5 py-1 text-left font-mono text-xs transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none', entry.path === chosen && 'bg-muted')}
                                                onClick={() => setSelected(entry.path)}
                                            >
                                                {entry.path}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        ) : (
                            <p className="p-3 text-xs text-muted-foreground">No file list supplied.</p>
                        )}
                    </nav>

                    <div className="flex min-h-0 flex-col overflow-auto">
                        <div className="border-b px-3 py-1.5 font-mono text-xs text-muted-foreground">{chosen ?? 'No file selected'}</div>
                        {diff ? (
                            <pre className="min-h-32 flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre" aria-label={`Diff for ${diff.path}`} tabIndex={0}>{diff.text}</pre>
                        ) : (
                            <p className="p-3 text-xs text-muted-foreground">{chosen ? 'No diff supplied for this file.' : 'No diff supplied.'}</p>
                        )}
                        <section className="border-t p-3" aria-label="Artifact">
                            <h3 className="mb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Artifact</h3>
                            {artifact ? (
                                artifact.kind === 'html' ? (
                                    <HtmlFrame html={artifact.text} title={artifact.title} />
                                ) : artifact.kind === 'markdown' ? (
                                    <Markdown text={artifact.text} />
                                ) : (
                                    <CodeBlock lang={artifact.lang} text={artifact.text} />
                                )
                            ) : (
                                <p className="text-xs text-muted-foreground">No artifact supplied for this job.</p>
                            )}
                        </section>
                    </div>
                </div>
            )}
        </section>
    );
}
