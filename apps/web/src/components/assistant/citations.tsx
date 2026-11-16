import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { BookOpenIcon, BriefcaseIcon, ChevronRightIcon, ExternalLinkIcon, FileTextIcon } from 'lucide-react';
import { citationsSummary, collectCitations, groupCitations, type Citation, type CitationKind } from '@/lib/assistant-citations';
import { cn } from '@/lib/utils';
import type { AssistantMessage } from './cards/types';

const ICON: Record<CitationKind, typeof BriefcaseIcon> = { job: BriefcaseIcon, knowledge: BookOpenIcon, memory: FileTextIcon };

function CitationLink({ citation }: { citation: Citation }) {
    const Icon = ICON[citation.kind];
    const body = (
        <>
            <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-foreground">{citation.title}</span>
                {citation.detail ? <span className="block truncate text-[11px] text-muted-foreground">{citation.detail}</span> : null}
            </span>
            {citation.href ? <ExternalLinkIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
        </>
    );
    const className = 'flex items-start gap-2 rounded-md px-1.5 py-1 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none';
    if (!citation.href) return <span className={cn(className, 'cursor-default')}>{body}</span>;
    if (citation.kind === 'job') {
        const jobId = citation.href.startsWith('/jobs/') ? decodeURIComponent(citation.href.slice('/jobs/'.length)) : citation.id;
        return (
            <Link to="/jobs/$jobId" params={{ jobId }} className={className}>
                {body}
            </Link>
        );
    }
    return (
        <a href={citation.href} target="_blank" rel="noreferrer" className={className}>
            {body}
        </a>
    );
}

/** "Sources · 3": the jobs, knowledge hits and memories an answer used, deduped and folded away until asked for. */
export function Citations({ steps, className }: { steps: ReadonlyArray<{ message: AssistantMessage }>; className?: string | undefined }) {
    const [open, setOpen] = useState(false);
    const citations = collectCitations(steps.map((step) => step.message));
    if (!citations.length) return null;
    const groups = groupCitations(citations);
    return (
        <div className={cn('rounded-xl border bg-card/40 text-sm', className)}>
            <button type="button" className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[12px] font-medium text-muted-foreground focus-visible:underline focus-visible:outline-none" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
                <FileTextIcon className="size-3.5" aria-hidden="true" />
                <span className="flex-1">Sources · {citationsSummary(citations)}</span>
                <ChevronRightIcon className={cn('size-3.5 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />
            </button>
            {open ? (
                <div className="grid gap-2 border-t px-2 py-2">
                    {groups.map((group) => (
                        <section key={group.kind} aria-label={group.label}>
                            <h4 className="px-1.5 pb-0.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">{group.label}</h4>
                            <ul className="grid gap-0.5">
                                {group.items.map((citation) => (
                                    <li key={`${citation.kind}:${citation.id}`}>
                                        <CitationLink citation={citation} />
                                    </li>
                                ))}
                            </ul>
                        </section>
                    ))}
                </div>
            ) : null}
        </div>
    );
}
