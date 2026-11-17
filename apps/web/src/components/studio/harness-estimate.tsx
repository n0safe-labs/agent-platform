/** Pre-run token and cost estimate for a stored harness. Assumptions are printed next to the numbers. */
import { useState } from 'react';
import { CalculatorIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { DataSourceBadge } from '@/components/app/data-source';
import { Field, Notice } from '@/components/app/kit';
import { parseJsonObject, str } from '@/lib/studio';
import { harnessApi } from './harness-tools';

interface PhaseEstimate {
    phaseId: string;
    name: string;
    role: string;
    promptTokens: number;
    toolTokens: number;
    steps: number;
    stepsFromBudget: boolean;
    totalTokens: number;
    costUsd: number;
    overBudget: string[];
}

interface Estimate {
    phases: PhaseEstimate[];
    totals: { steps: number; totalTokens: number; costUsd: number };
    assumptionLines: string[];
    warnings: string[];
    overBudget: boolean;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

export function HarnessEstimatePanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [variables, setVariables] = useState('{\n  \n}');
    const [estimate, setEstimate] = useState<Estimate | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = async () => {
        setError('');
        const parsed = variables.trim() ? parseJsonObject(variables) : { ok: true as const, value: {} };
        if (!parsed.ok) {
            setError(parsed.error);
            return;
        }
        setBusy(true);
        try {
            const report = await harnessApi.estimate({ document: { scope, key, version }, ...(Object.keys(parsed.value).length ? { variables: parsed.value } : {}) });
            setEstimate(report.estimate as Estimate);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section className="grid gap-2 rounded-md border p-3">
            <p className="flex items-center gap-1.5 text-sm font-medium"><CalculatorIcon className="size-4" /> Pre-run estimate</p>
            <p className="text-xs text-muted-foreground">Tokens and cost per phase from the rendered prompts, tool allowlists and budgets. An estimate, not a metering.</p>
            <Field label="Variables for the prompt render" hint="Optional JSON object; unresolved placeholders are measured as written.">
                <Textarea value={variables} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setVariables(event.target.value)} />
            </Field>
            <Button type="button" size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => void run()}>
                <CalculatorIcon /> {busy ? 'Estimating…' : 'Estimate'}
            </Button>
            {error ? <Notice tone="err" title="Could not estimate this harness">{error}</Notice> : null}
            {estimate ? (
                <div className="grid gap-3 text-xs">
                    {estimate.overBudget ? <Notice tone="err" title="Over budget">The estimate crosses a phase budget or the harness step cap.</Notice> : <Notice tone="ok" title="Within budget">No phase budget or harness cap is crossed by the estimate.</Notice>}
                    <div className="flex flex-wrap gap-1.5">
                        <DataSourceBadge source="estimated" detail="Calculated from prompt length, budgets and the default prices; not a measured cost." />
                        <Badge variant="secondary">{estimate.totals.steps} steps</Badge>
                        <Badge variant="secondary">{estimate.totals.totalTokens.toLocaleString()} tokens</Badge>
                        <Badge variant="secondary">${estimate.totals.costUsd.toFixed(4)}</Badge>
                    </div>
                    <div className="overflow-x-auto rounded-md border">
                        <table className="w-full text-left text-xs">
                            <thead className="bg-muted/50 text-muted-foreground">
                                <tr>
                                    <th className="px-2 py-1.5 font-medium">Phase</th>
                                    <th className="px-2 py-1.5 font-medium">Prompt</th>
                                    <th className="px-2 py-1.5 font-medium">Tools</th>
                                    <th className="px-2 py-1.5 font-medium">Steps</th>
                                    <th className="px-2 py-1.5 font-medium">Tokens</th>
                                    <th className="px-2 py-1.5 font-medium">Cost</th>
                                </tr>
                            </thead>
                            <tbody>
                                {estimate.phases.map((phase) => (
                                    <tr key={phase.phaseId} className="border-t align-top">
                                        <td className="px-2 py-1.5">
                                            <span className="font-medium">{str(phase.phaseId)}</span>
                                            <span className="block text-muted-foreground">{str(phase.role)}</span>
                                        </td>
                                        <td className="px-2 py-1.5">{phase.promptTokens.toLocaleString()} tok</td>
                                        <td className="px-2 py-1.5">{phase.toolTokens.toLocaleString()} tok</td>
                                        <td className="px-2 py-1.5">{phase.steps}{phase.stepsFromBudget ? '' : '*'}</td>
                                        <td className="px-2 py-1.5">{phase.totalTokens.toLocaleString()}</td>
                                        <td className="px-2 py-1.5">${phase.costUsd.toFixed(4)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <p className="text-muted-foreground">* phase without a step budget: the assumed step count is in the assumptions below.</p>
                    <div className="grid gap-1">
                        <p className="font-medium uppercase tracking-wide text-muted-foreground">Assumptions</p>
                        <ul className="grid gap-0.5 text-muted-foreground">
                            {estimate.assumptionLines.map((line) => <li key={line}>{line}</li>)}
                        </ul>
                    </div>
                    {estimate.warnings.length ? (
                        <div className="grid gap-1">
                            <p className="font-medium uppercase tracking-wide text-muted-foreground">Warnings</p>
                            <ul className="grid gap-0.5 text-warning">
                                {estimate.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                            </ul>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
}
