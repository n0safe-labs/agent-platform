import { useState } from 'react';
import { CheckIcon, CircleDashedIcon, GitForkIcon, ListChecksIcon, PencilIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { StatusBadge } from '@/components/app/kit';
import { editPlanStep, planCounts, validatePlan, type AgentPlan } from '@/lib/assistant-plan';
import { cn } from '@/lib/utils';

/**
 * The numbered plan the assistant proposed. It stays in the thread after approval; before that the person may
 * edit each step (and whether it starts a sub-agent), then approve and run it.
 */
export function PlanCard({ plan, approved, busy, onApprove }: { plan: AgentPlan; approved: boolean; busy?: boolean; onApprove: (plan: AgentPlan) => void }) {
    const [editing, setEditing] = useState(false);
    const [drafts, setDrafts] = useState<Record<string, { title?: string; detail?: string; subAgent?: boolean }>>({});
    const [errors, setErrors] = useState<string[]>([]);
    const counts = planCounts(plan);

    const draft = plan.steps.reduce<AgentPlan>((next, step) => {
        const patch = drafts[step.id] ?? {};
        return editPlanStep(next, step.id, {
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.detail !== undefined ? { detail: patch.detail } : {}),
            ...(patch.subAgent !== undefined ? { subAgent: patch.subAgent } : {}),
        });
    }, plan);

    const change = (id: string, patch: { title?: string; detail?: string; subAgent?: boolean }) => {
        setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
        setErrors([]);
    };

    const approve = () => {
        if (busy) return;
        const checked = validatePlan(draft);
        if (!checked.ok) {
            setErrors(checked.errors);
            return;
        }
        setErrors([]);
        onApprove(checked.plan);
    };

    return (
        <section className={cn('grid gap-2 rounded-xl border bg-card/70 p-3 text-sm', approved ? 'border-success/30' : 'border-primary/30 bg-primary/5')} aria-label="Proposed plan">
            <header className="flex items-center gap-2">
                <ListChecksIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <h3 className="min-w-0 flex-1 truncate font-medium" title={plan.title}>{plan.title}</h3>
                {approved ? <StatusBadge tone="ok">Approved</StatusBadge> : <StatusBadge tone="info">Plan</StatusBadge>}
            </header>
            <p className="text-[11px] text-muted-foreground">
                {counts.steps} step{counts.steps === 1 ? '' : 's'}
                {counts.subAgents ? ` · ${counts.subAgents} sub-agent${counts.subAgents === 1 ? '' : 's'}` : ''}
                {approved ? ' · running below' : editing ? ' · edit, then approve' : ' · approve to run it'}
            </p>
            <ol className="grid gap-1.5">
                {draft.steps.map((step, index) => (
                    <li key={step.id} className="grid gap-1 rounded-lg border bg-background/70 px-2 py-1.5">
                        <div className="flex items-start gap-2">
                            <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border text-[10px] font-medium tabular-nums text-muted-foreground">{index + 1}</span>
                            <div className="min-w-0 flex-1">
                                {editing ? (
                                    <div className="grid gap-1">
                                        <label className="sr-only" htmlFor={`${step.id}-title`}>Step {index + 1} title</label>
                                        <Input id={`${step.id}-title`} value={step.title} onChange={(event) => change(step.id, { title: event.target.value })} className="h-7 text-xs" />
                                        <label className="sr-only" htmlFor={`${step.id}-detail`}>Step {index + 1} detail</label>
                                        <Input id={`${step.id}-detail`} value={step.detail} onChange={(event) => change(step.id, { detail: event.target.value })} placeholder="What it does" className="h-7 text-xs" />
                                    </div>
                                ) : (
                                    <>
                                        <p className="font-medium">{step.title}</p>
                                        {step.detail ? <p className="text-xs text-muted-foreground">{step.detail}</p> : null}
                                    </>
                                )}
                            </div>
                            <label className={cn('flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px]', step.subAgent ? 'border-info/40 bg-info/10 text-info' : 'text-muted-foreground')} title="Start a sub-agent for this step">
                                <input
                                    type="checkbox"
                                    checked={step.subAgent}
                                    disabled={!editing || approved}
                                    onChange={(event) => change(step.id, { subAgent: event.target.checked })}
                                    className="size-3 accent-current"
                                    aria-label={`Step ${index + 1} starts a sub-agent`}
                                />
                                <GitForkIcon className="size-3" aria-hidden="true" />
                                agent
                            </label>
                        </div>
                    </li>
                ))}
            </ol>
            {errors.length ? <p className="text-xs text-destructive" role="alert">{errors[0]}</p> : null}
            {!approved ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-muted-foreground">Nothing runs until you approve.</p>
                    <span className="flex items-center gap-1">
                        <Button type="button" size="xs" variant="ghost" aria-pressed={editing} onClick={() => { setEditing((value) => !value); setErrors([]); }}>
                            {editing ? <CheckIcon /> : <PencilIcon />}{editing ? 'Done editing' : 'Edit'}
                        </Button>
                        <Button type="button" size="xs" disabled={busy} onClick={approve}>
                            <CircleDashedIcon className={cn(busy && 'animate-spin')} />{busy ? 'Starting…' : 'Approve and run'}
                        </Button>
                    </span>
                </div>
            ) : null}
        </section>
    );
}
