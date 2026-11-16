import { useState } from 'react';
import { DownloadIcon, FileArchiveIcon, FileTextIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@n0safe-labs/ui/components/shadcn/dropdown-menu';
import { toast } from '@/components/app/kit';
import type { JobDetail } from '@/components/session/use-job-session';
import { bundleBaseName, bundleMarkdown, bundleZip } from '@/lib/job-bundle';
import { readEventPins } from '@/lib/job-event-notes';
import type { Session } from '@/lib/session';

function download(name: string, data: BlobPart, type: string) {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The job package: the facts, transcript, failure, diff stats and pinned annotations, either as one Markdown file or as
 * a ZIP with one small file per section. Built from what is already on the page; no extra request.
 */
export function ExportBundle({ job, session }: { job: JobDetail; session: Session }) {
    const [open, setOpen] = useState(false);
    const input = () => ({ job, session, annotations: readEventPins(job.id), origin: window.location.origin, exportedAt: new Date().toISOString() });
    const base = bundleBaseName(job);

    return (
        <DropdownMenu open={open} onOpenChange={setOpen}>
            <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" aria-label="Download a job package" title="Download the job package: transcript, failure, diff stats and annotations">
                    <DownloadIcon /><span className="hidden xl:inline">Export</span>
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel>Job package</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => { download(`${base}-bundle.md`, bundleMarkdown(input()), 'text/markdown;charset=utf-8'); toast.success('Bundle downloaded'); }}>
                    <FileTextIcon />Markdown (one file)
                </DropdownMenuItem>
                <DropdownMenuItem
                    onSelect={() => {
                        const bytes = bundleZip(input());
                        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
                        download(`${base}-bundle.zip`, buffer, 'application/zip');
                        toast.success('Bundle downloaded (5 files)');
                    }}
                >
                    <FileArchiveIcon />ZIP (5 files)
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
