import { FileIcon, FilePenLineIcon, FilesIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { EmptyState } from '@/components/app/kit';
import { ChangesPanel } from '@/components/session/panels';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { JobDetail } from '@/components/session/use-job-session';
import { deriveFiles, toolDomId, type FileEntry } from '@/lib/job-view';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

function FileRow({ file, kind, controller }: { file: FileEntry; kind: 'changed' | 'read'; controller: TranscriptController }) {
    const counts = [file.changes ? `${file.changes} edit${file.changes === 1 ? '' : 's'}` : '', file.reads ? `${file.reads} read${file.reads === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    return (
        <li>
            <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                title={`${file.path}: jump to the first call`}
                onClick={() => controller.jumpTo(toolDomId(file.firstToolId))}
            >
                {kind === 'changed' ? <FilePenLineIcon className="size-3.5 shrink-0 text-warning" aria-hidden="true" /> : <FileIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                <code className={cn('min-w-0 flex-1 truncate', file.deleted && 'text-destructive line-through')} dir="rtl"><bdi>{file.path}</bdi></code>
                {file.deleted ? <Badge variant="destructive" className="shrink-0">deleted</Badge> : file.moved ? <Badge variant="secondary" className="shrink-0">moved</Badge> : null}
                <span className="shrink-0 text-muted-foreground tabular-nums">{counts}</span>
            </button>
        </li>
    );
}

/** Files the agent changed and read, from its tool calls; each row jumps to the call in the transcript. */
export function FilesPanel({ session, job, controller }: { session: Session; job: JobDetail; controller: TranscriptController }) {
    const { changed, read } = deriveFiles(session);
    if (!changed.length && !read.length && !session.changes.length) return <EmptyState icon={<FilesIcon />} title="No files yet">Files the agent reads or changes show up here, with a link to each call.</EmptyState>;
    return (
        <div className="grid gap-4">
            {changed.length ? (
                <section className="grid gap-1">
                    <h3 className="flex items-center gap-2 text-sm font-medium">Changed <Badge variant="secondary">{changed.length}</Badge></h3>
                    <ul>{changed.map((file) => <FileRow key={file.path} file={file} kind="changed" controller={controller} />)}</ul>
                </section>
            ) : null}
            {read.length ? (
                <section className="grid gap-1">
                    <h3 className="flex items-center gap-2 text-sm font-medium">Read <Badge variant="secondary">{read.length}</Badge></h3>
                    <ul>{read.map((file) => <FileRow key={file.path} file={file} kind="read" controller={controller} />)}</ul>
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
