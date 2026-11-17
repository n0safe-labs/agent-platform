import { useQuery } from '@tanstack/react-query';
import { AlertTriangleIcon, CheckIcon, CpuIcon, RotateCcwIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { orpc } from '@/lib/api';
import { EMPTY_CHOICE, choiceLabel, choiceWarning, type ModelChoice } from '@/lib/assistant-model';
import { cn } from '@/lib/utils';

export interface ModelSelectorProps {
    /** The conversation the choice sticks to; `new` before the first message. */
    storageKey: string;
    choice: ModelChoice;
    onChange: (choice: ModelChoice) => void;
    /** What the server will actually use right now. */
    effective: { provider: string | null; model: string | null } | null;
}

const optionClass = 'h-8 w-full rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50';

/**
 * Provider, model and harness for this conversation. The server falls back to its own settings when a pick cannot be honoured;
 * the warning says so before the person sends anything.
 */
export function ModelSelector({ storageKey, choice, onChange, effective }: ModelSelectorProps) {
    const providers = useQuery({ ...orpc.plugins.providers.queryOptions({ input: {} }), retry: false, staleTime: 60_000 });
    const models = useQuery({ ...orpc.plugins.models.queryOptions({ input: { pluginId: choice.provider } }), enabled: Boolean(choice.provider), retry: false, staleTime: 60_000 });
    const plugins = useQuery({ ...orpc.plugins.list.queryOptions({ input: {} }), retry: false, staleTime: 60_000 });
    const harnesses = (plugins.data?.plugins ?? []).filter((plugin) => plugin.kind === 'harness');
    const facts = {
        providers: (providers.data?.providers ?? []).map((provider) => ({ id: provider.id, name: provider.name, ready: provider.ready })),
        models: (models.data?.models ?? []).map((model) => ({ id: model.id, label: model.label })),
        harnesses: harnesses.map((harness) => ({ id: harness.id, name: harness.name, enabled: harness.enabled })),
        effective,
    };
    // Only warn once the lists are known: a failed or pending query is not an unsupported choice.
    const settled = !providers.isLoading && !providers.isError && !models.isLoading && !models.isError && !plugins.isLoading && !plugins.isError;
    const warning = settled ? choiceWarning(choice, facts) : null;
    const chosen = Boolean(choice.provider || choice.model || choice.harness);

    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className={cn('inline-flex min-w-0 max-w-44 shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs whitespace-nowrap transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50', warning ? 'border-warning/50 text-warning' : chosen ? 'border-primary/40 bg-primary/5' : 'text-muted-foreground')}
                    aria-label="Provider, model and harness for this conversation"
                    title={warning ?? 'Provider, model and harness for this conversation'}
                >
                    <CpuIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate">{choiceLabel(choice, effective)}</span>
                    {warning ? <AlertTriangleIcon className="size-3 shrink-0" aria-hidden="true" /> : null}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="grid w-80 max-w-[calc(100vw-2rem)] gap-3 p-3">
                <div className="grid gap-1">
                    <label className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase" htmlFor={`${storageKey}-provider`}>Provider</label>
                    <select
                        id={`${storageKey}-provider`}
                        className={optionClass}
                        value={choice.provider}
                        onChange={(event) => onChange({ ...choice, provider: event.target.value, model: '' })}
                    >
                        <option value="">Automatic (server setting)</option>
                        {facts.providers.map((provider) => (
                            <option key={provider.id} value={provider.id}>{provider.ready ? provider.name : `${provider.name} (not ready)`}</option>
                        ))}
                    </select>
                </div>
                <div className="grid gap-1">
                    <label className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase" htmlFor={`${storageKey}-model`}>Model</label>
                    <select id={`${storageKey}-model`} className={optionClass} value={choice.model} disabled={!choice.provider} onChange={(event) => onChange({ ...choice, model: event.target.value })}>
                        <option value="">Provider default</option>
                        {facts.models.map((model) => (
                            <option key={model.id} value={model.id}>{model.label === model.id ? model.id : `${model.label} · ${model.id}`}</option>
                        ))}
                    </select>
                    {choice.provider && models.data?.error ? <p className="text-[11px] text-warning">{models.data.error}</p> : null}
                </div>
                <div className="grid gap-1">
                    <label className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase" htmlFor={`${storageKey}-harness`}>Harness for its jobs</label>
                    <select id={`${storageKey}-harness`} className={optionClass} value={choice.harness} onChange={(event) => onChange({ ...choice, harness: event.target.value })}>
                        <option value="">Default harness</option>
                        {facts.harnesses.map((harness) => (
                            <option key={harness.id} value={harness.id}>{harness.enabled ? harness.name : `${harness.name} (disabled)`}</option>
                        ))}
                    </select>
                </div>
                <div className="grid gap-1.5 border-t pt-2 text-[11px] text-muted-foreground">
                    <p className="flex items-center gap-1.5">
                        <CheckIcon className="size-3 shrink-0" aria-hidden="true" />
                        {effective?.provider ? <>Effective now: <span className="font-mono text-foreground">{[effective.provider, effective.model].filter(Boolean).join(' · ')}</span></> : 'The assistant cannot run right now.'}
                    </p>
                    {warning ? <p className="flex items-start gap-1.5 text-warning" role="status"><AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />{warning}</p> : null}
                    {chosen ? (
                        <Button type="button" size="xs" variant="ghost" className="justify-self-start" onClick={() => onChange(EMPTY_CHOICE)}>
                            <RotateCcwIcon />Use the server’s choice
                        </Button>
                    ) : null}
                </div>
            </PopoverContent>
        </Popover>
    );
}
