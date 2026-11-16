import { memo, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BotIcon, BrainIcon, ChevronRightIcon, CircleHelpIcon, CircleXIcon, CheckCircle2Icon, InfoIcon, SendIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { LoadingButton, toast } from '@/components/app/kit';
import { ArtifactButton } from '@/components/assistant/artifacts';
import { RichText } from '@/components/rich-text';
import { orpc, invalidateRouters } from '@/lib/api';
import { artifactsFromMessage } from '@/lib/artifacts';
import { useAuth } from '@/lib/auth';
import type { Phase } from '@/lib/job-view';
import { usePersistentOpen } from '@/lib/expand-state';
import { stripSpawnBlocks, type TranscriptItem } from '@/lib/session';
import { explainNoticePrompt } from '@/lib/hitl';
import { cn } from '@/lib/utils';
import type { QuestionForm } from '@agent-platform/api-contracts';
import { AccessRequestCard } from './access';
import { CopyButton } from './copy-button';
import { ExplainStep } from './hitl';
import { Highlight } from './highlight';
import { QuestionFormView } from './question-form';
import { RelTime } from './rel-time';
import type { AccessRequest } from './use-job-session';

const LONG = 1600;

/** The agent's words. Streaming and searched text stay plain (re-parsing markdown on every delta would flicker, and a highlight needs the raw text). */
export const Assistant = memo(function Assistant({ text, at, streaming, query, focused, domId, collapsible }: { text: string; at: string; streaming: boolean; query: string; focused: boolean; domId: string; collapsible: boolean }) {
    const clean = stripSpawnBlocks(text);
    const [expanded, setExpanded] = usePersistentOpen(`message:${domId}:expanded`, false);
    const artifacts = useMemo(() => (clean ? artifactsFromMessage(domId, clean) : []), [clean, domId]);
    if (!clean) return null;
    const clamp = collapsible && clean.length > LONG && !expanded && !query.trim() && !focused;
    return (
        <div id={domId} className={cn('group/msg flex scroll-mt-16 gap-3 rounded-lg', focused && 'ring-2 ring-primary')}>
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-background text-foreground ring-1 ring-border" aria-hidden="true"><BotIcon className="size-4" /></span>
            <div className="min-w-0 flex-1 rounded-lg bg-muted/50 px-3 py-2">
                <div className={cn('relative', clamp && 'max-h-72 overflow-hidden')}>
                    {streaming || query.trim() ? <p className="whitespace-pre-wrap break-words text-sm"><Highlight text={clean} query={query} /></p> : <RichText markdown={clean} />}
                    {clamp ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-muted to-transparent" aria-hidden="true" /> : null}
                </div>
                {collapsible && clean.length > LONG && !query.trim() ? <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Show more'}</Button> : null}
                {artifacts.length ? <div className="mt-1.5"><ArtifactButton artifacts={artifacts} compact label={`${artifacts.length} artifact${artifacts.length === 1 ? '' : 's'}`} /></div> : null}
                <div className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                    <RelTime iso={at} />
                    <span className="opacity-0 transition-opacity group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 [@media(hover:none)]:opacity-100"><CopyButton text={clean} label="Copy message" /></span>
                </div>
            </div>
        </div>
    );
});

/** Thinking stays folded until asked for. */
export const Reasoning = memo(function Reasoning({ text, live, query, focused, domId }: { text: string; live: boolean; query: string; focused: boolean; domId: string }) {
    const [open, setOpen] = usePersistentOpen(`reasoning:${domId}`, false);
    return (
        <Collapsible open={open || focused} onOpenChange={setOpen} id={domId} className={cn('ml-10 scroll-mt-16 rounded-md', focused && 'ring-2 ring-primary')}>
            <CollapsibleTrigger className="flex items-center gap-1.5 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                <ChevronRightIcon className={cn('size-3 transition-transform motion-reduce:transition-none', (open || focused) && 'rotate-90')} aria-hidden="true" />
                <BrainIcon className="size-3.5" aria-hidden="true" />
                {live ? 'Thinking…' : 'Reasoning'}
            </CollapsibleTrigger>
            <CollapsibleContent>
                <p className="mt-1 whitespace-pre-wrap break-words border-l-2 pl-3 text-xs italic leading-relaxed text-muted-foreground"><Highlight text={text} query={query} /></p>
            </CollapsibleContent>
        </Collapsible>
    );
});

export function TaskPrompt({ prompt, title }: { prompt: string | null; title: string }) {
    const [open, setOpen] = usePersistentOpen('task:prompt:expanded', false);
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

export function AnswerBox({ jobId }: { jobId: string }) {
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

export function Questions({ questions, form, answered, jobId, ask }: { questions: string[]; form?: QuestionForm; answered: boolean; jobId: string; ask: boolean }) {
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

type NoticeItem = Extract<TranscriptItem, { kind: 'notice' }>;

const askedRequests = (item: NoticeItem, requests: AccessRequest[]): AccessRequest[] =>
    item.type === 'agent.access_requested' && Array.isArray(item.event.payload?.requests)
        ? (item.event.payload.requests as Array<{ id?: string }>).map((entry) => requests.find((request) => request.id === entry.id)).filter((request): request is AccessRequest => Boolean(request))
        : [];

/** A plain system line; an error is boxed so it stands out. */
/** Write back to the agent that sent this update. It is stored as a coordination message, so the other agent hears it. */
function ReplyToAgent({ jobId }: { jobId: string }) {
    const [open, setOpen] = useState(false);
    const [text, setText] = useState('');
    const send = useMutation(
        orpc.orchestrator.say.mutationOptions({
            onSuccess: () => {
                toast.success('Reply sent');
                setText('');
                setOpen(false);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <button type="button" className="underline underline-offset-4 hover:text-foreground">Reply</button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))]">
                <form
                    className="grid gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        const body = text.trim();
                        if (body) send.mutate({ jobId, kind: 'note', scope: '', body });
                    }}
                >
                    <p className="text-sm font-medium">Reply to the other agent</p>
                    <Textarea
                        autoFocus
                        rows={3}
                        value={text}
                        maxLength={1000}
                        placeholder="A note it will hear next time it runs…"
                        aria-label="Reply to the other agent"
                        onChange={(event) => setText(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                                event.preventDefault();
                                const body = text.trim();
                                if (body) send.mutate({ jobId, kind: 'note', scope: '', body });
                            }
                        }}
                    />
                    <div className="flex items-center justify-end">
                        <Button type="submit" size="sm" disabled={!text.trim() || send.isPending}><SendIcon />Send</Button>
                    </div>
                </form>
            </PopoverContent>
        </Popover>
    );
}

export function NoticeRow({ item, requests, query, focused, domId }: { item: NoticeItem; requests: AccessRequest[]; query: string; focused: boolean; domId: string }) {
    const Icon = NOTICE_ICON[item.tone];
    const href = typeof item.event.payload?.href === 'string' && item.event.payload.href.startsWith('/') ? item.event.payload.href : null;
    const fromJobId = item.type === 'agent.message_received'
        ? typeof item.event.payload?.fromJobId === 'string' ? item.event.payload.fromJobId : null
        : item.type === 'job.sub_agent_update'
          ? typeof item.event.payload?.childJobId === 'string' ? item.event.payload.childJobId : null
          : null;
    return (
        <div id={domId} className={cn('ml-10 grid min-w-0 scroll-mt-16 grid-cols-[minmax(0,1fr)] gap-2 rounded-md', item.tone === 'err' && 'border border-destructive/40 bg-destructive/5 px-2.5 py-1.5', focused && 'ring-2 ring-primary')}>
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <Icon className={cn('size-3.5 shrink-0', NOTICE_TEXT[item.tone])} aria-hidden="true" />
                <span className="font-medium text-foreground"><Highlight text={item.title} query={query} /></span>
                {item.message ? <span className="min-w-0 break-words"><Highlight text={item.message} query={query} /></span> : null}
                {href ? <Link to={href as never} className="underline underline-offset-4 hover:text-foreground">Open</Link> : null}
                {fromJobId ? <ReplyToAgent jobId={fromJobId} /> : null}
                <ExplainStep prompt={explainNoticePrompt(item)} label="Explain this notice" />
                <RelTime iso={item.at} className="ml-auto text-[11px]" />
            </p>
        </div>
    );
}

const PHASE_TEXT: Record<Phase['tone'], string> = { ok: 'text-success', err: 'text-destructive', warn: 'text-warning', info: 'text-info', plain: 'text-muted-foreground' };

/** A phase change as a slim labelled line instead of a row of its own. Access requests keep their decision cards under it. */
export function PhaseDivider({ item, phase, requests, focused, domId }: { item: NoticeItem; phase: Phase; requests: AccessRequest[]; focused: boolean; domId: string }) {
    const asked = askedRequests(item, requests);
    return (
        <div id={domId} className={cn('grid min-w-0 scroll-mt-16 gap-2 rounded-md', focused && 'ring-2 ring-primary')}>
            <div role="separator" aria-label={phase.label} title={item.message ?? phase.label} className="flex items-center gap-3 text-[11px] text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                <span className="flex min-w-0 items-center gap-1.5"><span className={cn('size-1.5 shrink-0 rounded-full bg-current', PHASE_TEXT[phase.tone])} aria-hidden="true" /><span className="truncate font-medium uppercase tracking-wide">{phase.label}</span><RelTime iso={item.at} className="shrink-0 normal-case" /></span>
                <span className="h-px flex-1 bg-border" />
            </div>
            {asked.map((request) => <AccessRequestCard key={request.id} request={request} />)}
        </div>
    );
}
