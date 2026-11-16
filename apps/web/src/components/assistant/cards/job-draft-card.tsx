import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BriefcaseBusinessIcon, CheckCircle2Icon, ExternalLinkIcon, TriangleAlertIcon, XCircleIcon } from 'lucide-react';
import { validateJobDraft } from '@agent-platform/api-contracts';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { LoadingButton } from '@/components/app/kit';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { orpc } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useApplyResult } from '../use-thread-cache';
import type { AssistantCard } from './types';

type JobDraftCard = Extract<AssistantCard, { type: 'job_draft' }>;

const HARNESS_LABEL: Record<JobDraftCard['harness'], string> = { review: 'Review', test: 'Test', investigate: 'Investigate' };

/**
 * A job the assistant drafted, as an editable card. The person changes any field and confirms: the job is created from exactly
 * what the form holds. Before that, nothing has run.
 */
export function JobDraftCardView({ card, messageId }: { card: JobDraftCard; messageId?: string | undefined }) {
    const apply = useApplyResult();
    const [repository, setRepository] = useState(card.repository);
    const [title, setTitle] = useState(card.title);
    const [prompt, setPrompt] = useState(card.prompt);
    const [harness, setHarness] = useState<JobDraftCard['harness']>(card.harness);
    const create = useMutation(orpc.assistant.createJobDraft.mutationOptions({ onSuccess: (data) => apply(data, 'merge') }));
    const pending = card.status === 'pending';
    const checked = validateJobDraft({ repository, title, prompt, harness });
    const errors = checked.ok ? {} : checked.errors;
    const canCreate = pending && Boolean(messageId) && checked.ok && !create.isPending;

    return (
        <section className={cn('overflow-hidden rounded-xl border-2 bg-card text-sm shadow-sm', pending ? 'border-primary/50 bg-primary/5' : card.status === 'created' ? 'border-success/50 bg-success/5' : 'border-destructive/50 bg-destructive/5')} aria-label={`Job draft: ${card.title}`}>
            <header className="flex items-start gap-3 px-4 pt-3.5">
                <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', card.status === 'created' ? 'bg-success/15 text-success' : card.status === 'failed' ? 'bg-destructive/15 text-destructive' : 'bg-primary/15 text-primary')}>
                    <BriefcaseBusinessIcon className="size-4.5" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{pending ? 'Job draft · edit and confirm' : card.status === 'created' ? 'Created' : 'Could not be created'}</p>
                    <h4 className="text-base leading-snug font-semibold break-words">{title || card.title}</h4>
                </div>
            </header>

            {pending ? (
                <div className="grid gap-3 px-4 pt-2 pb-3.5">
                    <div className="grid gap-1 sm:grid-cols-2">
                        <label className="grid gap-1 text-[11px] font-medium text-muted-foreground">
                            Repository
                            <Input value={repository} onChange={(event) => setRepository(event.target.value)} aria-label="Repository" aria-invalid={Boolean(errors.repository)} className="h-8 text-sm" />
                            {errors.repository ? <span className="text-[11px] font-normal text-destructive">{errors.repository}</span> : null}
                        </label>
                        <label className="grid gap-1 text-[11px] font-medium text-muted-foreground">
                            Harness
                            <select value={harness} onChange={(event) => setHarness(event.target.value as JobDraftCard['harness'])} aria-label="Harness" className="h-8 w-full rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                                {(Object.keys(HARNESS_LABEL) as Array<JobDraftCard['harness']>).map((value) => (
                                    <option key={value} value={value}>{HARNESS_LABEL[value]}</option>
                                ))}
                            </select>
                        </label>
                    </div>
                    <label className="grid gap-1 text-[11px] font-medium text-muted-foreground">
                        Title
                        <Input value={title} onChange={(event) => setTitle(event.target.value)} aria-label="Job title" aria-invalid={Boolean(errors.title)} className="h-8 text-sm" />
                        {errors.title ? <span className="text-[11px] font-normal text-destructive">{errors.title}</span> : null}
                    </label>
                    <label className="grid gap-1 text-[11px] font-medium text-muted-foreground">
                        Prompt
                        <Textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} aria-label="Job prompt" aria-invalid={Boolean(errors.prompt)} rows={4} className="min-h-0 resize-y text-sm" />
                        {errors.prompt ? <span className="text-[11px] font-normal text-destructive">{errors.prompt}</span> : null}
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                        <LoadingButton type="button" size="sm" loading={create.isPending} disabled={!canCreate} onClick={() => create.mutate({ messageId: messageId!, repository, title, prompt, harness })}>
                            <CheckCircle2Icon />Create the job
                        </LoadingButton>
                        <span className="text-xs text-muted-foreground">Nothing runs until you create it.</span>
                        {!messageId ? <span className="text-xs text-muted-foreground">Open the conversation to confirm.</span> : null}
                    </div>
                </div>
            ) : null}

            {create.isError ? <p className="flex items-start gap-1.5 px-4 pb-3.5 text-xs text-destructive" role="alert"><TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{create.error.message}</span></p> : null}

            {card.status === 'created' ? (
                <div className="grid gap-2 px-4 pb-3.5">
                    <p className="flex flex-wrap items-center gap-2 text-success"><CheckCircle2Icon className="size-4" aria-hidden="true" /><span className="font-medium">The job is created.</span>{card.jobId ? <Link to="/jobs/$jobId" params={{ jobId: card.jobId }} className="inline-flex items-center gap-1 underline underline-offset-4">Open the job<ExternalLinkIcon className="size-3.5" aria-hidden="true" /></Link> : null}</p>
                    <p className="text-xs text-muted-foreground">{card.repository} · {HARNESS_LABEL[card.harness]}</p>
                </div>
            ) : null}
            {card.status === 'failed' ? <p className="flex items-start gap-1.5 px-4 pb-3.5 text-destructive" role="alert"><XCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{card.error ?? 'The job could not be created.'}</span></p> : null}
        </section>
    );
}
