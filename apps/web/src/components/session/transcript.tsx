import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDownIcon, BotIcon, DownloadIcon, BrainIcon, ChevronRightIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, CircleHelpIcon, CircleXIcon, InfoIcon, SearchIcon, TriangleAlertIcon, CheckCircle2Icon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { LoadingButton, toast } from '@/components/app/kit';
import { RichText } from '@/components/rich-text';
import { orpc, invalidateRouters } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { FAILURE_LABEL } from '@/lib/format';
import { exportFileName, sessionToMarkdown } from '@/lib/session-export';
import { ALL_FILTERS, filterItems, stripSpawnBlocks, type Session, type ToolPart, type TranscriptFilter, type TranscriptItem } from '@/lib/session';
import { cn } from '@/lib/utils';
import type { QuestionForm } from '@agent-platform/api-contracts';
import { AccessRequestCard } from './access';
import { CopyMarkdown } from './copy-markdown';
import { PresentCard } from './present-card';
import { RetryDialog } from './retry-dialog';
import { QuestionFormView } from './question-form';
import { ToolGroup, toolFailed, type ExpandSignal } from './tool-call';
import type { AccessRequest, JobDetail } from './use-job-session';

const PAGE = 150; // shortcut: render the newest 150 blocks; older ones on demand (no windowing library)
const FILTER_LABEL: Record<TranscriptFilter, string> = { messages: 'Messages', tools: 'Tools', reasoning: 'Reasoning', system: 'System' };

const time = (iso: string) => new Date(iso).toLocaleTimeString();

const Assistant = memo(function Assistant({ text, at, streaming }: { text: string; at: string; streaming: boolean }) {
    const clean = stripSpawnBlocks(text);
    if (!clean) return null;
    return (
        <div className="flex gap-3">
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-background text-foreground ring-1 ring-border" aria-hidden="true"><BotIcon className="size-4" /></span>
            <div className="min-w-0 flex-1 rounded-lg bg-muted/50 px-3 py-2">
                {/* Streaming text stays plain: re-parsing markdown (and diagrams) on every delta would flicker. */}
                {streaming ? <p className="whitespace-pre-wrap break-words text-sm">{clean}</p> : <RichText markdown={clean} />}
                <time className="mt-1 block text-[11px] text-muted-foreground" dateTime={at}>{time(at)}</time>
            </div>
        </div>
    );
});

const Reasoning = memo(function Reasoning({ text, live }: { text: string; live: boolean }) {
    const [open, setOpen] = useState(false);
    return (
        <Collapsible open={open} onOpenChange={setOpen} className="ml-10">
            <CollapsibleTrigger className="flex items-center gap-1.5 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                <ChevronRightIcon className={cn('size-3 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />
                <BrainIcon className="size-3.5" aria-hidden="true" />
                {live ? 'Thinking…' : 'Reasoning'}
            </CollapsibleTrigger>
            <CollapsibleContent>
                <p className="mt-1 whitespace-pre-wrap break-words border-l-2 pl-3 text-xs italic leading-relaxed text-muted-foreground">{text}</p>
            </CollapsibleContent>
        </Collapsible>
    );
});

function TaskPrompt({ prompt, title }: { prompt: string | null; title: string }) {
    const [open, setOpen] = useState(false);
    const long = (prompt?.length ?? 0) > 400;
    return (
        <div className="ml-auto max-w-[92%] rounded-lg border bg-secondary/60 px-3 py-2 text-sm">
            <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Task</p>
            {prompt ? (
                <>
                    <p className="whitespace-pre-wrap break-words">{open || !long ? prompt : `${prompt.slice(0, 400).trimEnd()}…`}</p>
                    {long ? <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show the full task'}</Button> : null}
                </>
            ) : (
                <p>{title}<span className="block text-xs text-muted-foreground">The agent's full instructions are not stored for this job.</span></p>
            )}
        </div>
    );
}

function AnswerBox({ jobId }: { jobId: string }) {
    const queryClient = useQueryClient();
    const { canWrite } = useAuth();
    const [reply, setReply] = useState('');
    const answer = useMutation(
        orpc.agentJobs.answer.mutationOptions({
            onSuccess: () => {
                toast.success('Answer sent — the agent continues with it');
                setReply('');
                void invalidateRouters(queryClient, 'agentJobs');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <div className="grid gap-2">
            <Textarea
                aria-label="Your answer"
                className="min-h-20 bg-background"
                placeholder={canWrite ? 'Add the missing information, links, names, or the decision the agent asked for…' : 'Read-only access'}
                value={reply}
                maxLength={10000}
                disabled={!canWrite}
                onChange={(event) => setReply(event.target.value)}
            />
            <div className="flex flex-wrap gap-2">
                <LoadingButton size="sm" disabled={!canWrite || !reply.trim()} loading={answer.isPending} onClick={() => answer.mutate({ jobId, answer: reply.trim() })}>Send answer</LoadingButton>
                <Button size="sm" variant="ghost" disabled={!canWrite || answer.isPending} onClick={() => answer.mutate({ jobId, answer: 'Continue with the best reasonable assumption and explain it in the final summary.' })}>Let it decide</Button>
            </div>
        </div>
    );
}

function Questions({ questions, form, answered, jobId, ask }: { questions: string[]; form?: QuestionForm; answered: boolean; jobId: string; ask: boolean }) {
    const { canWrite } = useAuth();
    return (
        <div className={cn('ml-10 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border p-3 text-sm', ask ? 'border-warning/50 bg-warning/5' : 'bg-card')}>
            <p className="flex items-center gap-2 font-medium"><CircleHelpIcon className="size-4 text-warning" aria-hidden="true" />{answered ? 'The agent asked (answered)' : 'The agent needs more information'}</p>
            {/* A guided form is answered in its own wizard; once answered (or when it is no longer the open question) only its questions are listed. */}
            {form && ask ? (
                <QuestionFormView form={form} jobId={jobId} canAnswer={canWrite} />
            ) : (
                <>
                    <ol className="list-decimal space-y-1 pl-5">{questions.map((question, index) => <li key={`${index}-${question}`}>{question}</li>)}</ol>
                    {ask ? <AnswerBox jobId={jobId} /> : null}
                </>
            )}
        </div>
    );
}

const NOTICE_ICON = { ok: CheckCircle2Icon, err: CircleXIcon, warn: TriangleAlertIcon, info: InfoIcon, plain: InfoIcon } as const;
const NOTICE_TEXT = { ok: 'text-success', err: 'text-destructive', warn: 'text-warning', info: 'text-info', plain: 'text-muted-foreground' } as const;

function Notice({ item, requests }: { item: Extract<TranscriptItem, { kind: 'notice' }>; requests: AccessRequest[] }) {
    const Icon = NOTICE_ICON[item.tone];
    const asked = item.type === 'agent.access_requested' && Array.isArray(item.event.payload?.requests) ? (item.event.payload.requests as Array<{ id?: string }>).map((entry) => requests.find((request) => request.id === entry.id)).filter((request): request is AccessRequest => Boolean(request)) : [];
    return (
        <div className="ml-10 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <Icon className={cn('size-3.5 shrink-0', NOTICE_TEXT[item.tone])} aria-hidden="true" />
                <span className="font-medium text-foreground">{item.title}</span>
                {item.message ? <span className="min-w-0 break-words">{item.message}</span> : null}
                <time className="ml-auto text-[11px]" dateTime={item.at}>{time(item.at)}</time>
            </p>
            {asked.map((request) => <AccessRequestCard key={request.id} request={request} />)}
        </div>
    );
}

type Block = { kind: 'tools'; key: string; tools: ToolPart[] } | { kind: 'item'; item: TranscriptItem };

/** Consecutive tool calls become one group. */
const toBlocks = (items: TranscriptItem[]): Block[] => {
    const blocks: Block[] = [];
    for (const item of items) {
        const last = blocks[blocks.length - 1];
        if (item.kind === 'tool') {
            if (last?.kind === 'tools') last.tools.push(item.tool);
            else blocks.push({ kind: 'tools', key: item.key, tools: [item.tool] });
        } else blocks.push({ kind: 'item', item });
    }
    return blocks;
};

/** The conversation: toolbar (filter, search, expand), a scroller that sticks to the bottom only while you are there. */
export function Transcript({ job, session, live, accessRequests, className }: { job: JobDetail; session: Session; live: boolean; accessRequests: AccessRequest[]; className?: string }) {
    const [filters, setFilters] = useState<TranscriptFilter[]>(ALL_FILTERS);
    const [query, setQuery] = useState('');
    const [expand, setExpand] = useState<ExpandSignal>({ open: false, n: 0 });
    const [limit, setLimit] = useState(PAGE);
    // Only what went wrong: failed calls and error notices, so a long run can be read from its problems.
    const [onlyFailed, setOnlyFailed] = useState(false);
    const [atBottom, setAtBottom] = useState(true);
    const scroller = useRef<HTMLDivElement>(null);
    const inner = useRef<HTMLDivElement>(null);
    const stick = useRef(true);

    const visible = useMemo(() => {
        const base = filterItems(session.items, filters, query);
        return onlyFailed ? base.filter((item) => (item.kind === 'tool' ? toolFailed(item.tool) : item.kind === 'notice' && item.tone === 'err')) : base;
    }, [session.items, filters, query, onlyFailed]);
    const blocks = useMemo(() => toBlocks(visible.slice(-limit)), [visible, limit]);
    const hidden = Math.max(0, visible.length - limit);
    const prompt = session.task ?? job.prompt;
    const promptShown = filters.includes('messages') && (!query.trim() || `${prompt ?? ''} ${job.issueTitle ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()));

    const lastQuestions = [...session.items].reverse().find((item) => item.kind === 'questions');
    const waiting = job.state === 'WAITING_FOR_INPUT';
    const pendingAccess = accessRequests.some((request) => request.status === 'pending');
    const askNow = waiting && !pendingAccess;
    const last = session.items.at(-1);
    const streaming = live && last?.kind === 'text';
    const endedReason = job.failureMessage ?? (job.state === 'CANCELLED' ? 'The job was cancelled.' : job.state === 'TIMED_OUT' ? 'The job timed out.' : null);
    const finished = ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(job.state);

    // Follow the content (text deltas, a diagram finishing, a new group) while the reader is at the bottom.
    useEffect(() => {
        const content = inner.current;
        if (!content || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => {
            const el = scroller.current;
            if (el && stick.current) el.scrollTop = el.scrollHeight;
        });
        observer.observe(content);
        return () => observer.disconnect();
    }, []);
    const onScroll = () => {
        const el = scroller.current;
        if (!el) return;
        const near = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
        stick.current = near;
        setAtBottom(near);
    };
    const jump = () => {
        const el = scroller.current;
        if (!el) return;
        stick.current = true;
        el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    };

    return (
        <div className={cn('relative flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card', className)}>
            <div className="flex flex-wrap items-center gap-2 border-b p-2">
                <ToggleGroup type="multiple" variant="outline" size="sm" value={filters} onValueChange={(value) => setFilters(value as TranscriptFilter[])} aria-label="Show in the transcript">
                    {ALL_FILTERS.map((name) => <ToggleGroupItem key={name} value={name}>{FILTER_LABEL[name]}</ToggleGroupItem>)}
                </ToggleGroup>
                <div className="relative min-w-40 flex-1">
                    <SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input className="h-8 pl-7" type="search" placeholder="Search the transcript" aria-label="Search the transcript" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} />
                </div>
                {query.trim() ? <span className="text-xs text-muted-foreground" role="status">{visible.length} of {session.items.length}</span> : null}
                {session.toolErrors || onlyFailed ? (
                    <Button size="sm" variant={onlyFailed ? 'default' : 'outline'} aria-pressed={onlyFailed} onClick={() => { setOnlyFailed((value) => !value); setLimit(PAGE); }}>
                        <TriangleAlertIcon />{onlyFailed ? 'Showing failures' : `${session.toolErrors} failed`}
                    </Button>
                ) : null}
                <CopyMarkdown getText={() => sessionToMarkdown(job, session)} />
                <Button
                    size="icon-sm"
                    variant="outline"
                    aria-label="Download the session as Markdown"
                    title="Download the session as Markdown"
                    onClick={() => {
                        const url = URL.createObjectURL(new Blob([sessionToMarkdown(job, session)], { type: 'text/markdown;charset=utf-8' }));
                        const link = document.createElement('a');
                        link.href = url;
                        link.download = exportFileName(job);
                        link.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                ><DownloadIcon /></Button>
                <Button size="icon-sm" variant="outline" aria-label="Expand all tool details" title="Expand all tool details" onClick={() => setExpand((value) => ({ open: true, n: value.n + 1 }))}><ChevronsUpDownIcon /></Button>
                <Button size="icon-sm" variant="outline" aria-label="Collapse all tool details" title="Collapse all tool details" onClick={() => setExpand((value) => ({ open: false, n: value.n + 1 }))}><ChevronsDownUpIcon /></Button>
            </div>

            <div ref={scroller} onScroll={onScroll} role="log" aria-label="Agent session transcript" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain scrollbar-thin outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {/* One shrinkable column: a wide code block or table scrolls inside itself, never the whole chat sideways. */}
                <div ref={inner} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 p-4">
                    {promptShown ? <TaskPrompt prompt={prompt} title={job.issueTitle ?? `Work on ${job.sourceRef}`} /> : null}
                    {hidden ? <Button size="xs" variant="outline" className="justify-self-center" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(hidden, PAGE)} earlier of {hidden}</Button> : null}

                    {blocks.map((block) => {
                        if (block.kind === 'tools') return <ToolGroup key={block.key} tools={block.tools} expand={expand} />;
                        const { item } = block;
                        if (item.kind === 'text') return <Assistant key={item.key} text={item.text} at={item.at} streaming={streaming && item === last} />;
                        if (item.kind === 'reasoning') return <Reasoning key={item.key} text={item.text} live={live && item === last} />;
                        if (item.kind === 'questions') return <Questions key={item.key} questions={item.questions} form={item.form} answered={item.answered} jobId={job.id} ask={askNow && item === lastQuestions && !item.answered} />;
                        if (item.kind === 'present') return <PresentCard key={item.key} card={item.card} />;
                        return item.kind === 'notice' ? <Notice key={item.key} item={item} requests={accessRequests} /> : null;
                    })}

                    {!visible.length && session.items.length ? <p className="py-6 text-center text-sm text-muted-foreground">Nothing matches the filters or search.</p> : null}
                    {askNow && !lastQuestions ? (
                        <div className="ml-10 grid gap-2 rounded-lg border border-warning/50 bg-warning/5 p-3 text-sm">
                            <p className="flex items-center gap-2 font-medium"><CircleHelpIcon className="size-4 text-warning" aria-hidden="true" />The agent needs more information</p>
                            <p className="text-muted-foreground">It asked on the issue; its wording is in the session above. Answer here and the job continues.</p>
                            <AnswerBox jobId={job.id} />
                        </div>
                    ) : null}
                    {waiting && pendingAccess ? <p className="ml-10 text-sm text-warning" role="status">Waiting for an administrator to approve repository access.</p> : null}
                    {live && !waiting ? (
                        <p className="ml-10 flex items-center gap-2 text-xs text-muted-foreground" role="status">
                            <span className="size-2 animate-pulse rounded-full bg-info motion-reduce:animate-none" aria-hidden="true" />
                            {session.items.length ? 'Working…' : 'Waiting for the agent’s first step…'}
                        </p>
                    ) : null}
                    {finished && !session.turns.length ? <p className="ml-10 text-sm text-muted-foreground">The session ended before the agent wrote anything.</p> : null}
                    {finished && endedReason && job.state !== 'SUCCEEDED' ? (
                        <div className="ml-10 flex flex-wrap items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" role="status">
                            <CircleXIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                                <p className="font-medium">{FAILURE_LABEL[job.failureKind ?? ''] ?? (job.state === 'CANCELLED' ? 'Cancelled' : 'The job did not finish')}</p>
                                <p className="break-words text-muted-foreground">{endedReason}</p>
                            </div>
                            <RetryDialog jobId={job.id} size="sm" />
                        </div>
                    ) : null}
                </div>
            </div>

            {!atBottom ? (
                <Button size="sm" variant="secondary" className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-md" onClick={jump}>
                    <ArrowDownIcon /> Jump to latest
                </Button>
            ) : null}
        </div>
    );
}
