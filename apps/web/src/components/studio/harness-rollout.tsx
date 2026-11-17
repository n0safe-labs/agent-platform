/** Staged rollout plan per project harness, with the auto-fallback decision from run outcomes. */
import { useState } from 'react';
import { RocketIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, Notice, StatusBadge, toast } from '@/components/app/kit';
import { str } from '@/lib/studio';
import { harnessApi } from './harness-tools';

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

interface RolloutPlan {
    project: string;
    harnessKey: string;
    targetVersion: number | null;
    stages: number[];
    stageIndex: number;
    state: 'active' | 'paused' | 'rolled_back' | 'complete';
    policy: { minSamples: number; maxFailureRate: number; fallbackOnRefusal: boolean };
    history: Array<{ at: string; stage: number; action: string; reason: string }>;
    updatedAt: string;
}

interface RolloutEnforcement {
    enforced: boolean;
    mechanism: 'executor-version-routing' | 'none';
    percentage: number;
    targetVersion: number | null;
    previousVersion: number | null;
    reason: string;
}

interface RolloutDecision {
    action: 'advance' | 'hold' | 'fallback';
    reason: string;
    percentage: number;
    samples: number;
    failureRate: number;
    nextPercentage: number | null;
    complete: boolean;
}

const stateTone = (state: RolloutPlan['state']) => (state === 'complete' ? 'ok' : state === 'active' ? 'warn' : 'err') as 'ok' | 'warn' | 'err';
const percentageOf = (plan: RolloutPlan) => (plan.state === 'paused' || plan.state === 'rolled_back' ? 0 : plan.stages[plan.stageIndex] ?? 0);

/** Create the 5% / 25% / 100% plan, then advance or fall back from real outcomes. */
export function HarnessRolloutPanel({ scope, key, version, canWrite }: { scope: string; key: string; version: number; canWrite: boolean }) {
    const [plan, setPlan] = useState<RolloutPlan | null>(null);
    const [enforcement, setEnforcement] = useState<RolloutEnforcement | null>(null);
    const [decision, setDecision] = useState<RolloutDecision | null>(null);
    const [stages, setStages] = useState('5, 25, 100');
    const [minSamples, setMinSamples] = useState('3');
    const [maxFailureRate, setMaxFailureRate] = useState('25');
    const [outcomes, setOutcomes] = useState('');
    const [apply, setApply] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setBusy(true);
        setError('');
        try {
            const response = await harnessApi.rollout({ scope, key });
            setPlan(response.plan as RolloutPlan | null);
            setEnforcement(response.enforcement as RolloutEnforcement);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const save = async () => {
        setError('');
        const parsedStages = stages.split(',').map((stage) => Number(stage.trim())).filter((stage) => stage > 0);
        const samples = Number(minSamples);
        const failureRate = Number(maxFailureRate);
        if (parsedStages.length === 0 || !Number.isInteger(samples) || samples < 1 || !Number.isFinite(failureRate) || failureRate < 0 || failureRate > 100) {
            setError('Stages must be positive percentages; samples a positive integer; the failure ceiling a percentage 0–100.');
            return;
        }
        setBusy(true);
        try {
            const response = await harnessApi.saveRollout({
                scope,
                key,
                stages: parsedStages,
                targetVersion: version,
                policy: { minSamples: samples, maxFailureRate: failureRate / 100, fallbackOnRefusal: true },
            });
            setPlan(response.plan as RolloutPlan);
            setDecision(null);
            const stored = await harnessApi.rollout({ scope, key });
            setEnforcement(stored.enforcement as RolloutEnforcement);
            toast.success('Rollout plan saved');
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const evaluate = async () => {
        setError('');
        let parsedOutcomes: Array<{ status: 'succeeded' | 'failed' | 'cancelled'; refused: boolean }> | undefined;
        if (outcomes.trim()) {
            try {
                const value: unknown = JSON.parse(outcomes);
                if (!Array.isArray(value)) throw new Error('expected an array');
                parsedOutcomes = value.map((entry) => {
                    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
                    const status = str(record.status, 'succeeded');
                    if (status !== 'succeeded' && status !== 'failed' && status !== 'cancelled') throw new Error(`unknown status "${status}"`);
                    return { status, refused: record.refused === true };
                });
            } catch (failure) {
                setError(`Outcomes must be a JSON array of { status, refused }: ${errorText(failure)}`);
                return;
            }
        }
        setBusy(true);
        try {
            const response = await harnessApi.evaluateRollout({ scope, key, ...(parsedOutcomes ? { outcomes: parsedOutcomes } : {}), apply });
            setPlan(response.plan as RolloutPlan);
            setDecision(response.decision as RolloutDecision);
            const stored = await harnessApi.rollout({ scope, key });
            setEnforcement(stored.enforcement as RolloutEnforcement);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><RocketIcon className="size-4" /> Rollout plan</p>
            <p className="text-xs text-muted-foreground">
                Stages are persisted per project. The executor routes each job id by its stable bucket: inside the stage it runs the target version, outside it runs the previous version. Refusals and failures roll the plan back to 0%.
            </p>
            {enforcement ? (
                <div className={enforcement.enforced ? 'rounded-md border border-success/40 bg-success/5 px-3 py-2 text-xs' : 'rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-xs'}>
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                        <StatusBadge tone={enforcement.enforced ? 'ok' : 'warn'}>{enforcement.enforced ? 'Enforced' : 'Stored, not enforced'}</StatusBadge>
                        {enforcement.enforced ? <span className="text-muted-foreground">mechanism: executor version routing</span> : null}
                    </p>
                    <p className="text-muted-foreground">{enforcement.reason}</p>
                </div>
            ) : null}
            <div className="grid gap-2 sm:grid-cols-3">
                <Field label="Stages (%)" hint="Comma separated, ascending.">
                    <Textarea value={stages} rows={1} className="font-mono text-xs" spellCheck={false} onChange={(event) => setStages(event.target.value)} />
                </Field>
                <Field label="Minimum samples">
                    <Textarea value={minSamples} rows={1} className="font-mono text-xs" spellCheck={false} onChange={(event) => setMinSamples(event.target.value)} />
                </Field>
                <Field label="Failure ceiling (%)">
                    <Textarea value={maxFailureRate} rows={1} className="font-mono text-xs" spellCheck={false} onChange={(event) => setMaxFailureRate(event.target.value)} />
                </Field>
            </div>
            <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void load()}>{busy ? 'Loading…' : 'Load plan'}</Button>
                <Button type="button" size="sm" disabled={busy || !canWrite} onClick={() => void save()}>Save plan</Button>
            </div>
            {error ? <Notice tone="err" title="Rollout request failed">{error}</Notice> : null}
            {plan ? (
                <div className="grid gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge tone={stateTone(plan.state)}>{plan.state.replace('_', ' ')}</StatusBadge>
                        <Badge variant="secondary">{percentageOf(plan)}% traffic</Badge>
                        <Badge variant="outline">stage {Math.min(plan.stageIndex + 1, plan.stages.length)}/{plan.stages.length}</Badge>
                        {plan.targetVersion ? <Badge variant="outline">v{plan.targetVersion}</Badge> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1" aria-label="Rollout stages">
                        {plan.stages.map((stage, index) => (
                            <Badge key={stage} variant={index === plan.stageIndex ? 'default' : 'outline'}>
                                {stage}%{index === plan.stageIndex ? ' · current' : ''}
                            </Badge>
                        ))}
                    </div>
                    <p className="text-muted-foreground">Stages: {plan.stages.join(' → ')}. Fall back on refusal: {plan.policy.fallbackOnRefusal ? 'yes' : 'no'}; failure ceiling {Math.round(plan.policy.maxFailureRate * 100)}% over at least {plan.policy.minSamples} sample(s).</p>
                    <Field label="Outcomes JSON" hint="Optional array of { status: succeeded|failed|cancelled, refused?: boolean }. Empty reads the stored usage.">
                        <Textarea value={outcomes} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setOutcomes(event.target.value)} />
                    </Field>
                    <label className="flex items-center gap-2">
                        <input type="checkbox" checked={apply} onChange={(event) => setApply(event.target.checked)} />
                        Persist the decision
                    </label>
                    <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void evaluate()}>Evaluate outcomes</Button>
                    {decision ? (
                        <Notice tone={decision.action === 'fallback' ? 'err' : decision.action === 'advance' ? 'ok' : 'warn'} title={`${decision.action} · ${decision.percentage}%`}>
                            {decision.reason}
                            {decision.nextPercentage !== null ? ` Next: ${decision.nextPercentage}%.` : ''}
                        </Notice>
                    ) : null}
                    {plan.history.length ? (
                        <ul className="grid gap-1">
                            {[...plan.history].reverse().slice(0, 8).map((entry) => (
                                <li key={`${entry.at}-${entry.action}-${entry.stage}`} className="rounded-md border px-2 py-1">
                                    <span className="font-medium">{entry.action}</span> at {entry.stage}% · {entry.reason}
                                </li>
                            ))}
                        </ul>
                    ) : null}
                </div>
            ) : <p className="text-xs text-muted-foreground">No rollout plan stored for this project harness yet.</p>}
        </section>
    );
}
