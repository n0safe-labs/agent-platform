/** Cost and latency simulator: configured model prices plus the stored run medians, per phase and per model. */
import { useState } from 'react';
import { GaugeIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { DataSourceBadge } from '@/components/app/data-source';
import { Field, Notice } from '@/components/app/kit';
import { linesOf, parseJsonObject } from '@/lib/studio';
import { harnessApi } from './harness-tools';

const section = 'grid gap-2 rounded-md border p-3';
const errorText = (error: unknown) => (error instanceof Error ? error.message : 'The request failed');

type ValueSource = 'measured' | 'estimated';

interface ModelSimulation {
    model: string;
    provider: string;
    costSource: ValueSource | 'mixed';
    timeSource: 'history' | 'throughput' | 'mixed';
    phases: Array<{ phaseId: string; costUsd: number; minutes: number; totalTokens: number; costSource: ValueSource; timeSource: 'history' | 'throughput' }>;
    totals: { steps: number; totalTokens: number; costUsd: number; minutes: number };
    delta: { costPct: number; timePct: number };
    cheapest: boolean;
    fastest: boolean;
}

interface Simulation {
    models: ModelSimulation[];
    history: { jobs: number; medianDurationMs: number | null; medianCostUsd: number | null; phases: Array<{ phaseId: string; jobs: number; medianDurationMs: number | null; medianCostUsd: number | null }> };
    historyDelta: { costPct: number; timePct: number } | null;
    notes: string[];
}

const sourceBadge = (source: ValueSource | 'mixed') =>
    source === 'measured' ? <DataSourceBadge source="measured" /> : source === 'mixed' ? <Badge variant="outline">Measured + estimated</Badge> : <DataSourceBadge source="estimated" />;

const DEFAULT_MODELS = 'default | 3 | 15 | 60\nfast-small | 0.5 | 2 | 120';

function parseModels(text: string) {
    return linesOf(text).map((line) => {
        const [model = 'default', input = '3', output = '15', tps = '60'] = line.split('|').map((part) => part.trim());
        return {
            model,
            inputUsdPerMillion: Number(input),
            outputUsdPerMillion: Number(output),
            tokensPerSecond: Number(tps),
        };
    });
}

const minutes = (value: number) => (value >= 1 ? `${value.toFixed(1)} min` : `${Math.round(value * 60)} s`);

/** Compare models on the same spec. Prices are supplied here; time falls back to the stored medians. */
export function HarnessCostSimulatorPanel({ scope, key, version }: { scope: string; key: string; version: number }) {
    const [models, setModels] = useState(DEFAULT_MODELS);
    const [variables, setVariables] = useState('{}');
    const [simulation, setSimulation] = useState<Simulation | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const run = async () => {
        setError('');
        const parsed = parseJsonObject(variables.trim() || '{}');
        if (!parsed.ok) {
            setError(parsed.error);
            return;
        }
        const prices = parseModels(models);
        if (prices.some((price) => !Number.isFinite(price.inputUsdPerMillion) || !Number.isFinite(price.outputUsdPerMillion) || !(price.tokensPerSecond > 0))) {
            setError('Each line must be `model | input price | output price | tokens per second`, with numbers.');
            return;
        }
        setBusy(true);
        try {
            const response = await harnessApi.simulateCosts({
                document: { scope, key, version },
                models: prices,
                ...(Object.keys(parsed.value).length ? { variables: parsed.value } : {}),
            });
            setSimulation(response.simulation as Simulation);
        } catch (failure) {
            setError(errorText(failure));
        } finally {
            setBusy(false);
        }
    };

    const baseline = simulation?.models[0] ?? null;

    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><GaugeIcon className="size-4" /> Cost & latency simulator</p>
            <p className="text-xs text-muted-foreground">
                These are <span className="font-medium">your prices</span> (USD per million input/output tokens), not a provider invoice. A recorded per-phase median replaces the price estimate for that phase; every other number is an estimate and badged as such. Never a measured cost.
            </p>
            <Field label="Models (your prices)" hint="One per line: model | input $/M | output $/M | tokens per second">
                <Textarea value={models} rows={3} className="font-mono text-xs" spellCheck={false} onChange={(event) => setModels(event.target.value)} />
            </Field>
            <Field label="Preview variables" hint="Optional JSON object.">
                <Textarea value={variables} rows={2} className="font-mono text-xs" spellCheck={false} onChange={(event) => setVariables(event.target.value)} />
            </Field>
            <Button type="button" size="sm" className="w-fit" disabled={busy} onClick={() => void run()}>
                {busy ? 'Simulating…' : 'Run simulation'}
            </Button>
            {error ? <Notice tone="err" title="Could not simulate">{error}</Notice> : null}
            {simulation ? (
                <div className="grid gap-3 text-xs">
                    {simulation.history.jobs > 0 ? (
                        <div className="grid gap-1">
                            <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                                <DataSourceBadge source="measured" /> {simulation.history.jobs} recorded run(s)
                                {simulation.history.medianDurationMs !== null ? ` · median ${minutes(simulation.history.medianDurationMs / 60_000)}` : ''}
                                {simulation.history.medianCostUsd !== null ? ` · median $${simulation.history.medianCostUsd.toFixed(4)}` : ''}
                                {simulation.historyDelta ? ` (estimate vs history: cost ${simulation.historyDelta.costPct}%, time ${simulation.historyDelta.timePct}%)` : ''}
                            </p>
                            {simulation.history.phases.length ? (
                                <ul className="grid gap-0.5 text-muted-foreground">
                                    {simulation.history.phases.map((phase) => (
                                        <li key={phase.phaseId} className="flex flex-wrap items-center gap-1.5">
                                            <span className="font-medium">{phase.phaseId}</span>
                                            {phase.medianCostUsd !== null ? <span>${phase.medianCostUsd.toFixed(4)}</span> : <span>no cost recorded</span>}
                                            {phase.medianDurationMs !== null ? <span>· {minutes(phase.medianDurationMs / 60_000)}</span> : null}
                                            <DataSourceBadge source={phase.jobs > 0 ? 'measured' : 'empty'} />
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="text-muted-foreground"><DataSourceBadge source="empty" /> No per-phase medians yet; phases fall back to the price estimate.</p>}
                        </div>
                    ) : (
                        <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                            <DataSourceBadge source="empty" /> No runs yet in this scope; every number below is estimated from your prices and the model throughput.
                        </p>
                    )}
                    <div className="overflow-x-auto rounded-md border">
                        <table className="w-full text-left text-xs">
                            <thead className="bg-muted/50 text-muted-foreground">
                                <tr>
                                    <th className="px-2 py-1.5 font-medium">Model</th>
                                    <th className="px-2 py-1.5 font-medium">Steps</th>
                                    <th className="px-2 py-1.5 font-medium">Tokens</th>
                                    <th className="px-2 py-1.5 font-medium">Cost</th>
                                    <th className="px-2 py-1.5 font-medium">Time</th>
                                    <th className="px-2 py-1.5 font-medium">vs first</th>
                                </tr>
                            </thead>
                            <tbody>
                                {simulation.models.map((model) => (
                                    <tr key={model.model} className="border-t align-top">
                                        <td className="px-2 py-1.5">
                                            <span className="font-medium">{model.model}</span>
                                            <span className="flex flex-wrap gap-1 pt-0.5">
                                                {model.cheapest ? <Badge variant="secondary">cheapest</Badge> : null}
                                                {model.fastest ? <Badge variant="secondary">fastest</Badge> : null}
                                                <Badge variant="outline">{model.timeSource}</Badge>
                                            </span>
                                        </td>
                                        <td className="px-2 py-1.5">{model.totals.steps}</td>
                                        <td className="px-2 py-1.5">{model.totals.totalTokens.toLocaleString()}</td>
                                        <td className="px-2 py-1.5">
                                            <span className="flex flex-wrap items-center gap-1">${model.totals.costUsd.toFixed(4)} {sourceBadge(model.costSource)}</span>
                                        </td>
                                        <td className="px-2 py-1.5">
                                            <span className="flex flex-wrap items-center gap-1">{minutes(model.totals.minutes)} {model.timeSource === 'history' ? <DataSourceBadge source="measured" /> : model.timeSource === 'mixed' ? <Badge variant="outline">Measured + throughput</Badge> : <DataSourceBadge source="estimated" detail="Estimated from model throughput." />}</span>
                                        </td>
                                        <td className="px-2 py-1.5">{model.delta.costPct}% / {model.delta.timePct}%</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {baseline ? (
                        <div className="overflow-x-auto rounded-md border">
                            <table className="w-full text-left text-xs">
                                <thead className="bg-muted/50 text-muted-foreground">
                                    <tr>
                                        <th className="px-2 py-1.5 font-medium">Baseline phase · {baseline.model}</th>
                                        <th className="px-2 py-1.5 font-medium">Tokens</th>
                                        <th className="px-2 py-1.5 font-medium">Cost</th>
                                        <th className="px-2 py-1.5 font-medium">Time</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {baseline.phases.map((phase) => (
                                        <tr key={phase.phaseId} className="border-t">
                                            <td className="px-2 py-1.5">{phase.phaseId}</td>
                                            <td className="px-2 py-1.5">{phase.totalTokens.toLocaleString()}</td>
                                            <td className="px-2 py-1.5">
                                                <span className="flex flex-wrap items-center gap-1">${phase.costUsd.toFixed(4)} {sourceBadge(phase.costSource)}</span>
                                            </td>
                                            <td className="px-2 py-1.5">
                                                <span className="flex flex-wrap items-center gap-1">{minutes(phase.minutes)} {phase.timeSource === 'history' ? <DataSourceBadge source="measured" /> : <DataSourceBadge source="estimated" />}</span>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : null}
                    {simulation.notes.length ? <ul className="grid gap-0.5 text-muted-foreground">{simulation.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
                </div>
            ) : null}
        </section>
    );
}
