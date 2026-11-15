import { CheckIcon, CircleDotIcon, CircleIcon, ListChecksIcon } from 'lucide-react';
import { Progress } from '@n0safe-labs/ui/components/shadcn/progress';
import { EmptyState } from '@/components/app/kit';
import { PlanApproval } from '@/components/session/hitl';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { JobDetail } from '@/components/session/use-job-session';
import { derivePlan, toolDomId } from '@/lib/job-view';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';

/** The agent's latest todo list (its last `todo_write`), as a checklist with progress, plus plan approval when one is open. */
export function PlanPanel({ job, session, controller }: { job: JobDetail; session: Session; controller: TranscriptController }) {
    const plan = derivePlan(session);
    return (
        <div className="grid gap-3">
            <PlanApproval job={job} session={session} controller={controller} />
            {!plan ? <EmptyState icon={<ListChecksIcon />} title="No plan yet">When the agent writes a todo list, it shows up here and ticks off as it works.</EmptyState> : (
                <>
                    <div className="grid gap-1.5">
                        <div className="flex items-baseline justify-between text-sm">
                            <h3 className="font-medium">{plan.done} of {plan.total} done</h3>
                            <button type="button" className="text-xs text-muted-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none" onClick={() => controller.jumpTo(toolDomId(plan.toolId))}>Show in the session</button>
                        </div>
                        <Progress value={(plan.done / plan.total) * 100} aria-label="Plan progress" />
                    </div>
                    <ul className="grid gap-1.5 text-sm" aria-label="Plan">
                        {plan.items.map((item, index) => (
                            <li key={index} className={cn('flex items-start gap-2 rounded-md px-1.5 py-1', item.status === 'in_progress' && 'bg-info/10')}>
                                {item.status === 'completed' ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" /> : item.status === 'in_progress' ? <CircleDotIcon className="mt-0.5 size-4 shrink-0 text-info" aria-label="In progress" /> : <CircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="To do" />}
                                <span className={cn('min-w-0 break-words', item.status === 'completed' && 'text-muted-foreground line-through')}>{item.text}</span>
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </div>
    );
}
