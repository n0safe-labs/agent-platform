import { useId, useState, type ReactNode } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { CheckboxGroup, Field, SelectField } from '@/components/app/kit';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { FactsLine } from '@/components/platforms/plugin-fields';
import { OptionPicker } from '@/components/typed/option-picker';
import { TagInput } from '@/components/typed/tag-input';
import { orpc } from '@/lib/api';
import { cn } from '@/lib/utils';

/** Pieces shared by the project and overlay policy forms, so both offer exactly the same choices. */

const hint = (text: string) => <span className="text-muted-foreground font-normal">: {text}</span>;

export const ROLE_OPTIONS = [
    { value: 'issue_solver', label: <><strong>Solve issues</strong>{hint('write code and propose a fix')}</> },
    { value: 'code_reviewer', label: <><strong>Review pull requests</strong>{hint('read and report, no changes')}</> },
    { value: 'issue_triage', label: <><strong>Triage issues</strong>{hint('classify and suggest next steps')}</> },
] as const;

export const KIND_OPTIONS = [
    { value: 'issue', label: 'Issues' },
    { value: 'pull_request', label: 'Pull requests' },
] as const;

export const FOLLOW_UP_OPTIONS = [
    { value: 'off', label: 'Silent: no comments' },
    { value: 'status', label: 'Status: acknowledge, then one updated comment' },
    { value: 'detailed', label: 'Detailed: include provider and the full summary' },
] as const;

export const INHERIT = '__inherit__';

/** The AI provider and model pickers. Providers come from the installed plugins; models from the chosen provider. */
export function ProviderFields({ provider, model, onChange, inherit, disabled, allowedProviders, allowedModels, inheritLabel = 'Same as the project' }: {
    provider: string;
    model: string | null;
    onChange: (next: { provider: string; model: string | null }) => void;
    /** Offer an "inherit" choice (overlays). */
    inherit?: boolean;
    disabled?: boolean;
    /** The policy's allow-lists: only these are offered (empty/absent = everything). */
    allowedProviders?: string[];
    allowedModels?: string[];
    inheritLabel?: string;
}) {
    const providersQuery = useQuery(orpc.plugins.providers.queryOptions({ input: {} }));
    const providers = providersQuery.data?.providers ?? [];
    // A stored policy may hold an id the plugin used to have: the plugin itself says which ids are its own.
    const canonical = (stored: string) => {
        const value = stored === INHERIT ? '' : stored;
        if (!value) return '';
        return providers.find((entry) => entry.id === value)?.id ?? providers.find((entry) => entry.aliases.includes(value))?.id ?? value;
    };
    const effective = canonical(provider);
    const models = useQuery({ ...orpc.plugins.models.queryOptions({ input: { pluginId: effective } }), enabled: Boolean(effective) });
    const allowedIds = (allowedProviders ?? []).map(canonical);
    const list = providers.filter((entry) => !allowedIds.length || allowedIds.includes(entry.id) || entry.id === effective);
    const modelList = (models.data?.models ?? []).filter((entry) => !allowedModels?.length || allowedModels.includes(entry.id) || entry.id === model);
    const known = list.some((entry) => entry.id === effective);

    return (
        <>
            <SelectField
                label="AI provider"
                value={provider === INHERIT ? INHERIT : effective}
                disabled={disabled}
                options={[
                    ...(inherit ? [{ value: INHERIT, label: inheritLabel }] : []),
                    ...list.map((entry) => ({ value: entry.id, label: entry.ready ? entry.name : `${entry.name} (not ready)` })),
                    // A stored value whose plugin is gone or disabled stays visible instead of silently changing.
                    ...(effective && !known && !providersQuery.isLoading ? [{ value: effective, label: `${effective} (unavailable)` }] : []),
                ]}
                onChange={(value) => onChange({ provider: value, model: null })}
                hint={list.find((entry) => entry.id === effective)?.detail}
            />
            {effective ? (
                <Field label="Model" hint={models.data?.error ?? (models.isLoading ? 'Loading the provider’s models…' : undefined)}>
                    <OptionPicker
                        options={modelList.map((entry) => ({ value: entry.id, label: entry.label, hint: entry.label !== entry.id ? entry.id : undefined, group: entry.group, facts: entry }))}
                        loading={models.isLoading}
                        value={model ? [model] : []}
                        disabled={disabled}
                        allowCustom
                        placeholder={inherit ? inheritLabel : 'Provider default'}
                        clearLabel={inherit ? inheritLabel : 'Provider default'}
                        onChange={(next) => onChange({ provider, model: next[0] ?? null })}
                        aria-label="Model"
                    />
                    <FactsLine facts={modelList.find((entry) => entry.id === model)} />
                </Field>
            ) : null}
        </>
    );
}

export function LabelPicker({ label, hint: help, labels, value, onChange, disabled }: {
    label: ReactNode; hint?: ReactNode; labels: string[]; value: string[]; onChange: (value: string[]) => void; disabled?: boolean;
}) {
    // Labels already chosen stay listed even if they no longer exist on the host.
    const all = [...new Set([...labels, ...value])].sort((a, b) => a.localeCompare(b));
    return (
        <Field label={label} hint={help} className={cn(disabled && 'pointer-events-none opacity-60')}>
            <CheckboxGroup options={all.map((entry) => ({ value: entry, label: entry }))} value={value} onChange={onChange} empty="No labels yet." />
        </Field>
    );
}

export const CAPABILITY_KIND_LABELS: Record<string, string> = {
    web_host: 'Web hosts',
    budget: 'More steps or minutes',
    secret: 'A credential',
    tool: 'An MCP tool server',
    approval: "A person's approval",
    resources: 'A bigger worker',
    action: 'A sensitive platform action',
};

/** The board's own allow and deny lists for the agent's toolbox. The deny list also matches MCP server names. */
export function ToolPolicyFields({ allowed, blocked, onAllowed, onBlocked, tools }: {
    allowed: string[]; blocked: string[]; onAllowed: (value: string[]) => void; onBlocked: (value: string[]) => void; tools: string[];
}) {
    return (
        <>
            <Field label="Tools it may use" hint="Empty = every tool the project allows. The run gets only these (the harness and preset still narrow).">
                <CheckboxGroup options={tools.map((name) => ({ value: name, label: name }))} value={allowed} onChange={onAllowed} empty="No tool catalogue available." />
            </Field>
            <Field label="Tools it never uses" hint="Wins over the allow list. An MCP server with that name is refused too.">
                <TagInput
                    value={blocked}
                    onChange={onBlocked}
                    suggestions={tools}
                    placeholder="Add a tool or an MCP server"
                    emptyLabel="Nothing blocked"
                    validate={(text) => (/^[A-Za-z0-9._-]{1,64}$/.test(text) ? null : 'Use a tool name or an MCP server name')}
                    aria-label="Tools it never uses"
                />
            </Field>
        </>
    );
}

/** Which capability kinds agents on this board may ask for. Empty = whatever the project's rules already allow. */
export function CapabilityPolicyFields({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }) {
    return (
        <Field label="What agents may ask for" hint="Narrows the project's rules. Empty = every kind.">
            <CheckboxGroup
                options={Object.entries(CAPABILITY_KIND_LABELS).map(([kind, label]) => ({ value: kind, label }))}
                value={value}
                onChange={onChange}
            />
        </Field>
    );
}

/** One value per line (paths, model ids). The text is kept as typed; the list is parsed on every change. */
export function LinesField({ label, hint: help, value, onChange, placeholder, disabled, rows = 3 }: {
    label: ReactNode; hint?: ReactNode; value: string[]; onChange: (value: string[]) => void; placeholder?: string; disabled?: boolean; rows?: number;
}) {
    const id = useId();
    const [text, setText] = useState(value.join('\n'));
    return (
        <Field label={label} hint={help} htmlFor={id}>
            <Textarea
                id={id}
                rows={rows}
                value={text}
                disabled={disabled}
                placeholder={placeholder}
                spellCheck={false}
                className="resize-y font-mono text-[13px]"
                onChange={(event) => {
                    setText(event.target.value);
                    onChange([...new Set(event.target.value.split('\n').map((line) => line.trim()).filter(Boolean))]);
                }}
            />
        </Field>
    );
}

/** Which AI providers (and, optionally, which models) a policy lets jobs use. Empty = anything. */
export function AllowedAiFields({ providers, models, onProviders, onModels, intro }: {
    providers: string[]; models: string[]; onProviders: (value: string[]) => void; onModels: (value: string[]) => void; intro?: ReactNode;
}) {
    const list = useQuery(orpc.plugins.providers.queryOptions({ input: {} })).data?.providers ?? [];
    const known = new Set(list.map((entry) => entry.id));
    // Model suggestions come from the providers that are allowed (or from all of them when none is picked), so models are picked, not remembered.
    const asked = providers.length ? providers : list.map((entry) => entry.id);
    const modelLists = useQueries({ queries: asked.map((pluginId) => ({ ...orpc.plugins.models.queryOptions({ input: { pluginId } }), enabled: Boolean(pluginId) })) });
    const modelSuggestions = [...new Map(modelLists.flatMap((query) => query.data?.models ?? []).map((model) => [model.id, { value: model.id, label: model.label !== model.id ? `${model.label}` : undefined, hint: model.label !== model.id ? model.id : undefined }])).values()];
    return (
        <>
            <Field label="Providers it may use" hint={intro ?? 'Leave all unchecked to allow any installed provider. The provider and model chosen must be on these lists.'}>
                <CheckboxGroup
                    options={[
                        ...list.map((entry) => ({ value: entry.id, label: entry.name })),
                        ...providers.filter((id) => !known.has(id)).map((id) => ({ value: id, label: `${id} (unavailable)` })),
                    ]}
                    value={providers}
                    onChange={onProviders}
                    empty="No providers installed."
                />
            </Field>
            <Field label="Models it may use" hint="Pick from the providers' models, or add an id by hand. Empty = any model.">
                <TagInput value={models} onChange={onModels} suggestions={modelSuggestions} placeholder="Add a model" emptyLabel="Any model" aria-label="Models it may use" />
            </Field>
        </>
    );
}
