import { useEffect, useState } from 'react';
import { AlertCircleIcon, CheckIcon, ChevronRightIcon, Loader2Icon, SquareIcon, WrenchIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { argRows, runningMs, stepDuration, stepsSummary, type StepView } from '@/lib/assistant';
import { cn } from '@/lib/utils';
import { ToolCard, type ProjectItem } from './cards';
import type { AssistantMessage } from './cards/types';

type Step = StepView<AssistantMessage>;

/** Re-renders every `every` ms while `active`; the clock of steps that have not finished. */
export function useNow(active: boolean, every = 500): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) return;
        setNow(Date.now());
        const id = window.setInterval(() => setNow(Date.now()), every);
        return () => window.clearInterval(id);
    }, [active, every]);
    return now;
}

function StatusIcon({ status }: { status: Step['status'] }) {
    if (status === 'running') return <Loader2Icon className="size-3.5 animate-spin text-info motion-reduce:animate-none" aria-label="Running" />;
    if (status === 'error') return <XIcon className="size-3.5 text-destructive" aria-label="Failed" />;
    return <CheckIcon className="size-3.5 text-success" aria-label="Done" />;
}

function StepRow({ step, now }: { step: Step; now: number }) {
    const [open, setOpen] = useState(false);
    const rows = argRows(step.args);
    const detail = rows.length > 0 || Boolean(step.error);
    const took = step.status === 'running' ? stepDuration(runningMs(step.startedAt, now)) : stepDuration(step.ms);
    const head = (
        <>
            <span className="grid size-5 shrink-0 place-items-center"><StatusIcon status={step.status} /></span>
            <span className={cn('min-w-0 flex-1 truncate text-left', step.status === 'error' && 'text-destructive')}>{step.label}</span>
            {took ? <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{took}</span> : null}
            {detail ? <ChevronRightIcon className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" /> : <span className="size-3.5 shrink-0" />}
        </>
    );
    return (
        <li className="text-[13px]">
            {detail ? (
                <button type="button" className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
                    {head}
                </button>
            ) : (
                <div className="flex w-full items-center gap-2 px-1.5 py-1">{head}</div>
            )}
            {open ? (
                <div className="mt-1 mb-1.5 ml-7 grid gap-2 rounded-lg border bg-muted/30 p-2.5 text-xs">
                    {rows.length ? (
                        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1">
                            {rows.map((row) => (
                                <div key={row.key} className="contents">
                                    <dt className="text-muted-foreground capitalize">{row.key}</dt>
                                    <dd className="min-w-0 font-mono break-words whitespace-pre-wrap">{row.value}</dd>
                                </div>
                            ))}
                        </dl>
                    ) : null}
                    {step.error ? (
                        <p className="flex items-start gap-1.5 text-destructive"><AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{step.error}</span></p>
                    ) : null}
                </div>
            ) : null}
        </li>
    );
}

/**
 * The tool calls of one turn. While the assistant works it is a "Working" card with a row per step; once the reply arrives it
 * folds into "Used N tools" (click to expand). Result cards stay visible either way, under the step that produced them.
 */
export function StepsGroup({ steps, live, onStop, stopping, onUseProject, compact }: { steps: Step[]; live: boolean; onStop?: (() => void) | undefined; stopping?: boolean | undefined; onUseProject?: ((item: ProjectItem) => void) | undefined; compact?: boolean | undefined }) {
    const [choice, setChoice] = useState<boolean | null>(null);
    const open = choice ?? live;
    const running = steps.some((step) => step.status === 'running');
    const now = useNow(live || running);
    const cards = steps.filter((step) => step.card);

    return (
        <div className="grid gap-2.5">
            <div className={cn('overflow-hidden rounded-xl border bg-card/60 text-sm', live && 'border-info/30 bg-info/5')}>
                <div className="flex items-center gap-1 pr-1.5">
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-[13px] font-medium focus-visible:outline-none focus-visible:underline" aria-expanded={open} onClick={() => setChoice(!open)}>
                        {live ? <Loader2Icon className="size-3.5 animate-spin text-info motion-reduce:animate-none" aria-hidden="true" /> : <WrenchIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />}
                        <span className="truncate">{stepsSummary(steps, live)}</span>
                        <ChevronRightIcon className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />
                    </button>
                    {live && onStop ? (
                        <Button type="button" size="xs" variant="outline" onClick={onStop} disabled={stopping} title="Stop (Esc)">
                            <SquareIcon className="fill-current" />Stop<kbd className="ml-0.5 hidden rounded border px-1 text-[10px] font-normal text-muted-foreground sm:inline">Esc</kbd>
                        </Button>
                    ) : null}
                </div>
                {open ? (
                    <ul className="grid gap-0.5 border-t px-1.5 py-1.5">
                        {steps.map((step) => (
                            <StepEntry key={step.id} step={step} now={now} onUseProject={onUseProject} />
                        ))}
                        {live && !steps.length ? <li className="px-1.5 py-1 text-[13px] text-muted-foreground">Getting started…</li> : null}
                    </ul>
                ) : null}
            </div>
            {!open && cards.length ? (
                <div className={cn('grid gap-2.5', compact && 'text-[13px]')}>
                    {cards.map((step) => (step.card ? <ToolCard key={step.id} card={step.card} onUseProject={onUseProject} messageId={step.id} /> : null))}
                </div>
            ) : null}
        </div>
    );
}

function StepEntry({ step, now, onUseProject }: { step: Step; now: number; onUseProject?: ((item: ProjectItem) => void) | undefined }) {
    return (
        <>
            <StepRow step={step} now={now} />
            {step.card ? <li className="mt-0.5 mb-2 ml-1.5"><ToolCard card={step.card} onUseProject={onUseProject} messageId={step.id} /></li> : null}
        </>
    );
}

/** Dots shown after the person's message until the first step appears. */
export function Typing() {
    return (
        <div className="flex items-center gap-1.5 py-2" role="status" aria-label="The assistant is thinking">
            <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/70 [animation-delay:-0.3s] motion-reduce:animate-none" />
            <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/70 [animation-delay:-0.15s] motion-reduce:animate-none" />
            <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground/70 motion-reduce:animate-none" />
        </div>
    );
}
