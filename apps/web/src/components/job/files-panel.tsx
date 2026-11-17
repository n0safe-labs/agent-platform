import { useState, type ReactNode } from 'react';
import { ArrowUpRightIcon, ChevronRightIcon, FileIcon, FilePenLineIcon, FilesIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { EmptyState } from '@/components/app/kit';
import { ChangesPanel } from '@/components/session/panels';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { JobDetail } from '@/components/session/use-job-session';
import { deriveFiles, toolDomId, type FileEntry } from '@/lib/job-view';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';
import { DiffNav, PatchView } from './diff-view';

function FileRow({ file, kind, open, onToggle, controller, children }: { file: FileEntry; kind: 'changed' | 'read'; open: boolean; onToggle: () => void; controller: TranscriptController; children?: ReactNode }) {
    const counts = [file.changes ? `${file.changes} edit${file.changes === 1 ? '' : 's'}` : '', file.reads ? `${file.reads} read${file.reads === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    const jump = () => controller.jumpTo(toolDomId(file.firstToolId));
    return (
        <li>
            <div className="flex min-w-0 items-center gap-1">
                <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                    title={kind === 'changed' ? `${file.path}: show its diff` : `${file.path}: jump to the first call`}
                    onClick={kind === 'changed' ? onToggle : jump}
                    aria-expanded={kind === 'changed' ? open : undefined}
                >
                    {kind === 'changed' ? <ChevronRightIcon className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden="true" /> : null}
                    {kind === 'changed' ? <FilePenLineIcon className="size-3.5 shrink-0 text-warning" aria-hidden="true" /> : <FileIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                    <code className={cn('min-w-0 flex-1 truncate', file.deleted && 'text-destructive line-through')} dir="rtl"><bdi>{file.path}</bdi></code>
                    {file.deleted ? <Badge variant="destructive" className="shrink-0">deleted</Badge> : file.moved ? <Badge variant="secondary" className="shrink-0">moved</Badge> : null}
                    <span className="hidden shrink-0 text-muted-foreground tabular-nums sm:inline">{counts}</span>
                </button>
                <Button size="icon-sm" variant="ghost" className="shrink-0" aria-label={`Jump to the call for ${file.path}`} title="Jump to the call" onClick={jump}>
                    <ArrowUpRightIcon />
                </Button>
            </div>
            {children}
        </li>
    );
}

/** Files the agent changed and read, from its tool calls; a changed file opens its diff, and every row can jump to the call. */
export function FilesPanel({ session, job, controller }: { session: Session; job: JobDetail; controller: TranscriptController }) {
    const { changed, read } = deriveFiles(session);
    const [open, setOpen] = useState<string | null>(null);
    if (!changed.length && !read.length && !session.changes.length) return <EmptyState icon={<FilesIcon />} title="No files yet">Files the agent reads or changes show up here, with a link to each call.</EmptyState>;
    const openIndex = open ? changed.findIndex((file) => file.path === open) : -1;
    const move = (delta: -1 | 1) => {
        const next = changed[openIndex + delta];
        if (next) setOpen(next.path);
    };
    return (
        <div className="grid gap-4">
            {changed.length ? (
                <section className="grid gap-1">
                    <h3 className="flex items-center gap-2 text-sm font-medium">Changed <Badge variant="secondary">{changed.length}</Badge></h3>
                    <ul>
                        {changed.map((file) => (
                            <FileRow key={file.path} file={file} kind="changed" open={open === file.path} onToggle={() => setOpen(open === file.path ? null : file.path)} controller={controller}>
                                {open === file.path ? (
                                    <div className="mt-1 ml-6 grid gap-1">
                                        <div className="flex justify-end">
                                            <DiffNav index={openIndex} total={changed.length} onPrev={() => move(-1)} onNext={() => move(1)} />
                                        </div>
                                        <PatchView jobId={job.id} path={file.path} />
                                    </div>
                                ) : null}
                            </FileRow>
                        ))}
                    </ul>
                </section>
            ) : null}
            {read.length ? (
                <section className="grid gap-1">
                    <h3 className="flex items-center gap-2 text-sm font-medium">Read <Badge variant="secondary">{read.length}</Badge></h3>
                    <ul>{read.map((file) => <FileRow key={file.path} file={file} kind="read" open={false} onToggle={() => {}} controller={controller} />)}</ul>
                </section>
            ) : null}
            {session.changes.length ? (
                <section className="grid gap-2">
                    <h3 className="text-sm font-medium">In the pull request</h3>
                    <ChangesPanel changes={session.changes} job={job} />
                </section>
            ) : null}
        </div>
    );
}
