import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDownIcon, ArrowUpIcon, ListTreeIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { EmptyState, toast } from '@/components/app/kit';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { JobDetail } from '@/components/session/use-job-session';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

type Step = { id: string; title: string; status: string; enabled: boolean; dependsOn: string[] };

const FENCE = /```agent-plan\s*\n([\s\S]*?)```/;

/** The latest structured plan card on the job, or null when the agent wrote none. */
export function planGraphOf(session: Pick<Session, 'items'>): { goal?: string; note?: string; steps: Step[] } | null {
    for (let index = session.items.length - 1; index >= 0; index -= 1) {
        const item = session.items[index];
        if (item.kind !== 'present' || item.card.key !== 'plan-graph' || typeof item.card.body !== 'string') continue;
        const match = FENCE.exec(item.card.body);
        if (!match) continue;
        try {
            const parsed = JSON.parse(match[1]) as { goal?: string; note?: string; steps?: Step[] };
            if (Array.isArray(parsed.steps) && parsed.steps.length) return { goal: parsed.goal, note: parsed.note, steps: parsed.steps.map((step) => ({ ...step, dependsOn: Array.isArray(step.dependsOn) ? step.dependsOn : [], enabled: step.enabled !== false })) };
        } catch {
            // A half-written card is ignored: the previous valid one may still be shown.
        }
    }
    return null;
}

/**
 * The editable plan graph: dependencies, status and disabled steps, with reorder/enable controls. A change is a steering
 * note, so the agent keeps ownership of the plan and sees the reviewer's edit at its next safe step.
 */
export function AgentPlanGraph({ job, session }: { job: JobDetail; session: Session; controller: TranscriptController }) {
    const { canWrite } = useAuth();
    const queryClient = useQueryClient();
    const graph = useMemo(() => planGraphOf(session), [session]);
    const signature = graph ? JSON.stringify(graph.steps.map((step) => [step.id, step.title, step.status, step.dependsOn, step.enabled])) : '';
    const [order, setOrder] = useState<Step[]>([]);
    const [enabled, setEnabled] = useState<Record<string, boolean>>({});
    useEffect(() => {
        setOrder(graph?.steps ?? []);
        setEnabled(Object.fromEntries((graph?.steps ?? []).map((step) => [step.id, step.enabled])));
        // Only a new plan card resets the local edit; other session events must not wipe it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signature]);
    const steer = useMutation(
        orpc.agentJobs.steer.mutationOptions({
            onSuccess: () => {
                toast.success('Sent. The agent reads the plan edit when it next asks for context.');
                void invalidateRouters(queryClient, 'agentJobs');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!graph) return <EmptyState icon={<ListTreeIcon />} title="No plan graph yet">When the agent writes a plan with steps and dependencies, it shows up here and can be edited.</EmptyState>;
    const move = (index: number, offset: number) => {
        const next = [...order];
        const target = index + offset;
        if (target < 0 || target >= next.length) return;
        [next[index], next[target]] = [next[target], next[index]];
        setOrder(next);
    };
    const send = () => {
        const lines = order.map((step, index) => `${index + 1}. ${step.id} ${step.title}${enabled[step.id] === false ? ' (disabled)' : ''}`);
        const text = `Plan update from the reviewer. Use exactly this step order and enabled set, then call plan_write with the updated graph before continuing:\n${lines.join('\n')}`.slice(0, 1_000);
        steer.mutate({ jobId: job.id, text, kind: 'note' });
    };
    const changed = order.some((step, index) => graph.steps[index]?.id !== step.id) || order.some((step) => enabled[step.id] !== graph.steps.find((entry) => entry.id === step.id)?.enabled);
    return (
        <div className="grid gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <ListTreeIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-medium">{graph.goal || 'Plan graph'}</h3>
                    {graph.note ? <p className="text-xs text-muted-foreground">{graph.note}</p> : null}
                </div>
            </div>
            <ol className="grid gap-1.5 text-sm" aria-label="Plan graph">
                {order.map((step, index) => (
                    <li key={step.id} className={cn('flex items-start gap-2 rounded-md border px-2 py-1.5', enabled[step.id] === false && 'opacity-60')}>
                        <input
                            type="checkbox"
                            className="mt-1 size-3.5 accent-primary"
                            aria-label={`Enable ${step.id}`}
                            checked={enabled[step.id] !== false}
                            disabled={!canWrite}
                            onChange={(event) => setEnabled((current) => ({ ...current, [step.id]: event.target.checked }))}
                        />
                        <div className="min-w-0 flex-1">
                            <p className={cn('break-words', step.status === 'completed' && 'text-muted-foreground line-through')}>{step.title}</p>
                            <p className="text-[11px] text-muted-foreground">
                                {step.id} · {step.status}
                                {step.dependsOn.length ? ` · after ${step.dependsOn.join(', ')}` : ''}
                            </p>
                        </div>
                        <div className="flex gap-0.5">
                            <Button type="button" size="icon" variant="ghost" className="size-6" aria-label={`Move ${step.id} earlier`} disabled={!canWrite || index === 0} onClick={() => move(index, -1)}><ArrowUpIcon className="size-3.5" /></Button>
                            <Button type="button" size="icon" variant="ghost" className="size-6" aria-label={`Move ${step.id} later`} disabled={!canWrite || index === order.length - 1} onClick={() => move(index, 1)}><ArrowDownIcon className="size-3.5" /></Button>
                        </div>
                    </li>
                ))}
            </ol>
            <Button type="button" size="sm" disabled={!canWrite || !changed || steer.isPending} onClick={send}>
                {steer.isPending ? 'Sending…' : 'Send plan edit as a steering note'}
            </Button>
        </div>
    );
}
