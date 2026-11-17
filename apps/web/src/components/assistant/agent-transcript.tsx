import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDownIcon, ChevronUpIcon, CircleAlertIcon, WrenchIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { DataSourceBadge, lastEventAge } from '@/components/app/data-source';
import { orpc } from '@/lib/api';
import { buildSession, type JobEvent, type TranscriptItem } from '@/lib/session';
import { describeTool } from '@/lib/tool-view';
import { cn } from '@/lib/utils';

const VISIBLE_STEPS = 4;

const oneLine = (text: string, max = 240) => text.replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * What a sub-agent is actually doing: its own messages, reasoning and tool calls, read straight from the conversation.
 * No job page, no redirect: the content is the card.
 */
export function AgentTranscript({
    conversationId,
    agentId,
    live,
    className,
    onStepsChange,
}: {
    conversationId: string;
    agentId: string;
    live: boolean;
    className?: string;
    /** Lets the card hide its one-line activity summary once real steps exist. */
    onStepsChange?: (hasSteps: boolean) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const query = useQuery({
        ...orpc.assistant.agentTranscript.queryOptions({ input: { conversationId, agentId } }),
        refetchInterval: live ? 3000 : false,
    });
    const events = (query.data?.events ?? []) as JobEvent[];
    const session = useMemo(() => buildSession(events, live), [events, live]);
    const items = session.items;
    const shown = expanded ? items : items.slice(-VISIBLE_STEPS);
    const hidden = items.length - shown.length;
    const last = items[items.length - 1];

    useEffect(() => {
        onStepsChange?.(items.length > 0);
    }, [items.length, onStepsChange]);

    if (query.isPending) return <p className={cn('text-[11px] text-muted-foreground', className)}>Reading its work…</p>;
    if (query.isError) return <p className={cn('text-[11px] text-destructive', className)}>Its activity could not be read.</p>;
    if (!items.length) {
        return (
            <p className={cn('flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground', className)}>
                {live ? 'Thinking…' : 'It left no steps behind.'}
                <DataSourceBadge source="unreported" detail={live ? 'No step has been reported yet; this is not a summary of its thinking.' : 'The runtime reported no steps for this run.'} />
            </p>
        );
    }

    return (
        <div className={cn('grid gap-1', className)}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-muted-foreground">{items.length} step{items.length === 1 ? '' : 's'}</span>
                <DataSourceBadge
                    source={live ? 'live' : 'measured'}
                    at={live ? lastEventAge(last?.at) : null}
                    detail={live ? 'Read from the sub-agent’s events while it runs.' : 'Reported by the sub-agent’s own runtime.'}
                />
            </div>
            <ul className="grid gap-1" aria-label="Sub-agent activity" aria-live={live ? 'polite' : undefined}>
                {shown.map((item) => <Step key={item.key} item={item} />)}
            </ul>
            {hidden > 0 || expanded ? (
                <div className="flex items-center gap-1">
                    <Button type="button" size="xs" variant="ghost" className="h-6 px-1.5 text-[11px] text-muted-foreground" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>
                        {expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
                        {expanded ? 'Show less' : `Show all ${items.length} steps`}
                    </Button>
                    {hidden > 0 && !expanded ? <span className="text-[11px] text-muted-foreground">{hidden} earlier</span> : null}
                </div>
            ) : null}
        </div>
    );
}

function Step({ item }: { item: TranscriptItem }) {
    if (item.kind === 'text') {
        return <li className="min-w-0 rounded-md bg-muted/40 px-2 py-1 text-xs whitespace-pre-wrap break-words text-foreground/90">{oneLine(item.text, 1200)}</li>;
    }
    if (item.kind === 'reasoning') {
        return <li className="min-w-0 border-l-2 border-muted pl-2 text-[11px] whitespace-pre-wrap break-words text-muted-foreground italic">{oneLine(item.text, 600)}</li>;
    }
    if (item.kind === 'tool') {
        const view = describeTool(item.tool);
        const failed = item.tool.isError || item.tool.status === 'denied';
        const target = view.target ? ` ${view.target}` : '';
        return (
            <li className={cn('flex min-w-0 items-start gap-1.5 text-[11px]', failed ? 'text-destructive' : 'text-muted-foreground')}>
                {failed ? <CircleAlertIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" /> : <WrenchIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />}
                <span className="min-w-0 break-words">
                    <span className="font-medium text-foreground/80">{view.verb}{target}</span>
                    <span> · {failed ? 'failed' : item.tool.status === 'running' ? 'running…' : 'done'}</span>
                </span>
            </li>
        );
    }
    if (item.kind === 'questions') {
        return <li className="min-w-0 text-[11px] whitespace-pre-wrap break-words text-warning">Asked: {oneLine(item.questions.join(' '), 400)}</li>;
    }
    if (item.kind === 'notice') {
        return <li className="min-w-0 text-[11px] break-words text-muted-foreground">{item.message ?? item.title}</li>;
    }
    return null;
}
