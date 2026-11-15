import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, Notice, SelectField } from '@/components/app/kit';
import { AllowedAiFields, FOLLOW_UP_OPTIONS, ProviderFields } from '@/components/policy-fields';
import { Section } from '@/components/projects/section';
import type { TabProps } from '@/components/projects/types';
import { orpc } from '@/lib/api';

/** Provider, model, harness, and what the bot says on the item. */
export function AiTab({ draft, set }: TabProps) {
    const plugins = useQuery(orpc.plugins.list.queryOptions({ input: {} }));
    const documents = useQuery(orpc.documents.list.queryOptions({ input: { kind: 'harness' } }));
    const harnesses = (plugins.data?.plugins ?? []).filter((plugin) => plugin.kind === 'harness' && (plugin.enabled || plugin.id === draft.harness));
    const options = harnesses.map((plugin) => ({ value: plugin.id, label: plugin.enabled ? plugin.name : `${plugin.name} (disabled)` }));
    // A stored harness whose plugin was removed stays visible instead of silently changing.
    if (draft.harness && !options.some((option) => option.value === draft.harness) && !plugins.isLoading) options.push({ value: draft.harness, label: `${draft.harness} (unavailable)` });
    const documentOptions = (documents.data?.documents ?? []).map((document) => ({ value: document.key, label: `${document.scope} · ${document.key} v${document.version}` }));

    return (
        <div className="grid gap-8">
            <Notice tone="info" title="Routing rules come first">
                A matching rule on the <Link to="/routing" className="underline">AI routing</Link> page overrides the provider and model chosen here.
            </Notice>
            <Section title="AI">
                <div className="grid gap-4 sm:grid-cols-2">
                    <ProviderFields allowedProviders={draft.allowedProviders} allowedModels={draft.allowedModels} provider={draft.provider} model={draft.model} inheritLabel="Provider default" onChange={(next) => set({ provider: next.provider, model: next.model })} />
                    <SelectField
                        label="Harness"
                        value={draft.harness}
                        clearLabel="Default"
                        options={options}
                        onChange={(harness) => set({ harness })}
                        hint="The runtime that drives the agent in this project's jobs."
                    />
                    <SelectField
                        label="Studio harness"
                        value={draft.harnessDocument}
                        clearLabel="No Studio harness (use the plugin/default prompt)"
                        options={documentOptions}
                        onChange={(harnessDocument) => set({ harnessDocument, harnessDocumentVersion: null })}
                        hint="Compiled from the versioned harness documents in Studio. Project scope wins over global; the plugin harness above is only used when this is empty."
                    />
                    <Field
                        label="Harness version"
                        hint="Optional pin. Leave empty to always use the current version; changes then take effect on the next job."
                        htmlFor="harness-version"
                    >
                        <Input
                            id="harness-version"
                            type="number"
                            min={1}
                            value={draft.harnessDocumentVersion ?? ''}
                            disabled={!draft.harnessDocument}
                            placeholder="Current"
                            onChange={(event) => set({ harnessDocumentVersion: event.target.value ? Number(event.target.value) : null })}
                        />
                    </Field>
                    <SelectField label="What it says on the issue" value={draft.followUp} options={FOLLOW_UP_OPTIONS.map((entry) => ({ value: entry.value as string, label: entry.label }))} onChange={(followUp) => set({ followUp })} />
                </div>
            </Section>
            <Section title="Allowed choices" hint="Restrict which providers and models people (and routing rules) can pick for this project.">
                <AllowedAiFields providers={draft.allowedProviders} models={draft.allowedModels} onProviders={(allowedProviders) => set({ allowedProviders })} onModels={(allowedModels) => set({ allowedModels })} />
            </Section>
        </div>
    );
}
