import { memo, useEffect, useState } from 'react';
import { ChevronRightIcon, Loader2Icon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { duration } from '@/lib/format';
import { readsSummary, toolDomId, toolFailedPart } from '@/lib/job-view';
import type { ToolPart } from '@/lib/session';
import { cn } from '@/lib/utils';
import { ToolCall, type ExpandSignal } from './tool-call';

const CAP = 30;

/** Consecutive read-only calls as one quiet row: "Looked at 7 files · 2 searches", the names, and the calls one click away. */
export const ReadsGroup = memo(function ReadsGroup({ tools, expand, focusId, query }: { tools: ToolPart[]; expand: ExpandSignal; focusId?: string | null; query?: string }) {
    const [open, setOpen] = useState(false);
    const [shown, setShown] = useState(CAP);
    const summary = readsSummary(tools);
    const running = tools.some((tool) => tool.status === 'running');
    const failed = tools.filter(toolFailedPart).length;
    const total = tools.reduce((sum, tool) => sum + (tool.durationMs ?? 0), 0);
    const holdsFocus = Boolean(focusId) && tools.some((tool) => toolDomId(tool.id) === focusId);
    useEffect(() => {
        if (expand.n) setOpen(expand.open);
    }, [expand]);
    useEffect(() => {
        if (holdsFocus) {
            setOpen(true);
            setShown(tools.length);
        }
    }, [holdsFocus, tools.length]);
    const visible = tools.length > shown ? tools.slice(-shown) : tools;
    const hidden = tools.length - visible.length;
    return (
        <Collapsible open={open} onOpenChange={setOpen} className="min-w-0 max-w-full overflow-hidden rounded-md">
            <CollapsibleTrigger className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring">
                <ChevronRightIcon className={cn('size-3.5 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />
                {running ? <Loader2Icon className="size-3.5 shrink-0 animate-spin text-info motion-reduce:animate-none" aria-label="Running" /> : null}
                <span className="shrink-0 font-medium text-foreground">{summary.title}</span>
                {summary.names.length ? (
                    <span className="min-w-0 truncate font-mono text-[11px]">
                        {summary.names.join(', ')}
                        {summary.more ? ` +${summary.more}` : ''}
                    </span>
                ) : null}
                {failed ? <span className="ml-auto flex shrink-0 items-center gap-1 text-destructive"><XIcon className="size-3" aria-hidden="true" />{failed} failed</span> : total >= 1000 ? <span className="ml-auto shrink-0 tabular-nums">{duration(total)}</span> : null}
            </CollapsibleTrigger>
            <CollapsibleContent className="min-w-0">
                <div className="ml-3 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 border-l pl-1">
                    {hidden ? <Button type="button" variant="ghost" size="xs" className="justify-self-center text-muted-foreground" onClick={() => setShown((count) => count + CAP)}>Show {Math.min(hidden, CAP)} earlier of {hidden}</Button> : null}
                    {visible.map((tool) => <ToolCall key={tool.id} tool={tool} expand={expand} focused={toolDomId(tool.id) === focusId} {...(query ? { query } : {})} />)}
                </div>
            </CollapsibleContent>
        </Collapsible>
    );
});

/** A write: path, +/- and an expandable diff, with a coloured edge so changes stand out from the reading around them. */
export const ChangeRow = memo(function ChangeRow({ tool, expand, focusId, query }: { tool: ToolPart; expand: ExpandSignal; focusId?: string | null; query?: string }) {
    return <ToolCall tool={tool} expand={expand} variant="change" focused={toolDomId(tool.id) === focusId} {...(query ? { query } : {})} />;
});
