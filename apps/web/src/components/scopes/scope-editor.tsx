import { useId, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription, AlertTitle } from '@n0safe-labs/ui/components/shadcn/alert';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { Field, LoadingButton, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { NamePattern } from '@/components/typed/name-pattern';
import { NumberField } from '@/components/typed/number-field';
import { ALLOW_PRESETS, BLOCK_PRESETS, PathList } from '@/components/typed/path-list';
import { Combobox } from '@/components/typed/combobox';
import { Section } from '@/components/projects/section';
import type { Platform } from '@/components/projects/types';
import { ANY_PLATFORM, CODE_REPOSITORY, parseTarget, targetKey, useDimensions, useDimensionValues, type Overrides, type ScopedSetting } from '@/components/scopes/shared';
import { orpc } from '@/lib/api';

type Tri = 'inherit' | 'on' | 'off';
const triOf = (value: boolean | undefined): Tri => (value === undefined ? 'inherit' : value ? 'on' : 'off');
const boolOf = (value: Tri): boolean | undefined => (value === 'inherit' ? undefined : value === 'on');
const TRI_OPTIONS: Array<{ value: Tri; label: string }> = [
    { value: 'inherit', label: 'Inherit' },
    { value: 'on', label: 'On' },
    { value: 'off', label: 'Off' },
];

/** Create or edit settings for one project, board, epic, component, repository… of a platform. Everything left on "Inherit" changes nothing. */
export function ScopeEditor({ setting, platforms, onClose, onSaved }: { setting: ScopedSetting | null; platforms: Platform[]; onClose: () => void; onSaved: () => void }) {
    const o = setting?.overrides ?? {};
    const [name, setName] = useState(setting?.name ?? '');
    const [enabled, setEnabled] = useState(setting?.enabled ?? true);
    // What it applies to is one choice: a platform and one of ITS dimensions ("Jira · Epic", "GitHub · Projects board").
    const [target, setTarget] = useState(setting ? targetKey(setting.sourcePlugin, setting.dimension) : '');
    const { platform: sourcePlugin, dimension } = target ? parseTarget(target) : { platform: ANY_PLATFORM, dimension: '' };
    const [pattern, setPattern] = useState(setting?.pattern ?? '');
    const [autonomy, setAutonomy] = useState<'interactive' | 'autonomous' | ''>(o.autonomy ?? '');
    const [publishDraftPr, setPublishDraftPr] = useState<Tri>(triOf(o.publishDraftPr));
    const [allowAccessRequests, setAllowAccessRequests] = useState<Tri>(triOf(o.allowAccessRequests));
    const [createIssues, setCreateIssues] = useState<Tri>(triOf(o.createIssues));
    const [createSubAgents, setCreateSubAgents] = useState<Tri>(triOf(o.createSubAgents));
    const [maxSubAgents, setMaxSubAgents] = useState<number | null>(o.maxSubAgents ?? null);
    const [effort, setEffort] = useState<'auto' | 'quick' | 'standard' | 'thorough' | ''>(o.effort ?? '');
    const [toolPreset, setToolPreset] = useState<'full' | 'no-shell' | 'read-only' | ''>(o.toolPreset ?? '');
    const [maxSteps, setMaxSteps] = useState<number | null>(o.maxSteps ?? null);
    const [instructions, setInstructions] = useState(o.instructions ?? '');
    const [allowedPaths, setAllowedPaths] = useState<string[]>(o.allowedPaths ?? []);
    const [blockedPaths, setBlockedPaths] = useState<string[]>(o.blockedPaths ?? []);
    const [error, setError] = useState<string | null>(null);
    const ids = useId();

    const dimensions = useDimensions();
    // A stored setting whose platform is off, or an older one with no platform, stays selectable instead of silently changing.
    const known = dimensions.options.some((option) => option.value === target);
    const choices = [
        ...dimensions.options.map((option) => ({ value: option.value, label: option.label })),
        ...(target && !known ? [{ value: target, label: `${dimensions.describe(sourcePlugin || null, dimension).platform} · ${dimensions.describe(sourcePlugin || null, dimension).label}` }] : []),
    ];
    const meta = target ? dimensions.describe(sourcePlugin || null, dimension) : null;
    // Pickers offer what the platform knows. Some dimensions only make sense inside one project (a Jira epic, a component),
    // so the person may narrow the suggestions to a project; that choice only filters the list and is not saved.
    const [within, setWithin] = useState('');
    const needsProject = ['epic', 'board', 'component', 'label'].includes(dimension) && Boolean(sourcePlugin) && dimensions.platforms.some((platform) => platform.id === sourcePlugin && platform.dimensions.some((entry) => entry.id === 'project'));
    const projects = useDimensionValues(sourcePlugin, needsProject ? 'project' : '');
    const suggestions = useDimensionValues(sourcePlugin, dimension, needsProject && within ? within : undefined);

    const done = {
        onSuccess: () => { toast.success(setting ? 'Settings saved' : 'Settings added'); onSaved(); },
        onError: (failure: Error) => { setError(failure.message); toast.error(failure.message); },
    };
    const create = useMutation(orpc.scopes.create.mutationOptions(done));
    const update = useMutation(orpc.scopes.update.mutationOptions(done));

    const overrides = (): Overrides => {
        const next: Overrides = {
            ...(autonomy ? { autonomy } : {}),
            ...(toolPreset ? { toolPreset } : {}),
            ...(effort ? { effort } : {}),
            ...(boolOf(publishDraftPr) !== undefined ? { publishDraftPr: boolOf(publishDraftPr) } : {}),
            ...(boolOf(allowAccessRequests) !== undefined ? { allowAccessRequests: boolOf(allowAccessRequests) } : {}),
            ...(boolOf(createIssues) !== undefined ? { createIssues: boolOf(createIssues) } : {}),
            ...(boolOf(createSubAgents) !== undefined ? { createSubAgents: boolOf(createSubAgents) } : {}),
            ...(maxSubAgents !== null ? { maxSubAgents } : {}),
            ...(maxSteps !== null ? { maxSteps } : {}),
            ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
            ...(allowedPaths.length ? { allowedPaths } : {}),
            ...(blockedPaths.length ? { blockedPaths } : {}),
        };
        return next;
    };
    const valid = Boolean(target) && pattern.trim().length > 0;
    const body = () => ({ name: name.trim() || undefined, enabled, dimension, sourcePlugin: sourcePlugin || null, pattern: pattern.trim(), overrides: overrides() });
    const submit = () => { setError(null); if (setting) update.mutate({ id: setting.id, ...body() }); else create.mutate(body()); };
    const tri = (label: string, value: Tri, set: (value: Tri) => void, hint?: string) => <SelectField label={label} value={value} options={TRI_OPTIONS} hint={hint} onChange={(next) => next && set(next)} />;

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{setting ? 'Edit scoped settings' : 'Add scoped settings'}</DialogTitle>
                    <DialogDescription>Applied on top of the project&apos;s own settings to the work that matches. The most specific scope wins; instructions of every matching scope are kept.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-6">
                    <TextField label="Name (optional)" value={name} maxLength={120} placeholder="Checkout epic" onChange={setName} />

                    <Section title="Applies to" hint="Platforms group work in their own ways: Jira has boards, epics and components; GitHub has organizations and Projects boards; GitLab has groups. Choose what this applies to, then which ones.">
                        <SelectField
                            label="What"
                            value={target}
                            placeholder={dimensions.isLoading ? 'Loading…' : 'Choose, for example Jira · Epic'}
                            options={choices}
                            onChange={(next) => { setTarget(next); setPattern(''); setWithin(''); }}
                            hint={meta?.hint}
                        />
                        {needsProject ? (
                            <Field label="Suggest from project (optional)" hint="Only narrows the list below; it is not saved.">
                                <Combobox value={within} onChange={setWithin} options={projects} clearLabel="All projects" placeholder="All projects" searchPlaceholder="Search a project" aria-label="Suggest from project" />
                            </Field>
                        ) : null}
                        {target ? (
                            <NamePattern
                                key={target}
                                label={meta?.label}
                                hint={meta?.example ? `For example ${meta.example}. Several values on one ticket (components, sprints) match when any of them does.` : undefined}
                                value={pattern}
                                onChange={setPattern}
                                suggestions={suggestions}
                                valueLabel={meta?.label ?? 'Name'}
                                emptyMeans="exact"
                            />
                        ) : null}
                    </Section>

                    <Section title="How the agent works here">
                        <SelectField
                            label="Autonomy"
                            value={autonomy}
                            clearLabel="Inherit"
                            options={[{ value: 'interactive', label: 'Interactive: may ask questions and request access' }, { value: 'autonomous', label: 'Fully autonomous: decides alone, never waits' }]}
                            onChange={(next) => setAutonomy(next)}
                        />
                        <SelectField
                            label="Effort"
                            value={effort}
                            clearLabel="Inherit"
                            options={[{ value: 'auto', label: 'Fits the task' }, { value: 'quick', label: 'Quick' }, { value: 'standard', label: 'Standard (verifier)' }, { value: 'thorough', label: 'Thorough (advisor + verifier)' }]}
                            onChange={(next) => setEffort(next)}
                        />
                        <SelectField
                            label="Toolbox"
                            value={toolPreset}
                            clearLabel="Inherit"
                            options={[{ value: 'full', label: 'Everything' }, { value: 'no-shell', label: 'No shell' }, { value: 'read-only', label: 'Read-only' }]}
                            onChange={(next) => setToolPreset(next)}
                        />
                        <div className="grid gap-4 sm:grid-cols-2">
                            {tri('Open a draft pull request', publishDraftPr, setPublishDraftPr)}
                            {tri('Request access to other repositories', allowAccessRequests, setAllowAccessRequests)}
                            {tri('Create follow-up issues', createIssues, setCreateIssues)}
                            {tri('Start sub-agents', createSubAgents, setCreateSubAgents)}
                        </div>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <NumberField label="Most sub-agents" value={maxSubAgents} onChange={setMaxSubAgents} min={0} max={50} inheritLabel="Inherit" />
                            <NumberField label="Steps per run" value={maxSteps} onChange={setMaxSteps} min={5} max={500} step={5} unit="steps" inheritLabel="Inherit" hint="Model calls the agent may use; on the last one it summarises where it stopped." />
                        </div>
                    </Section>

                    <Section title="Instructions" hint="Added to the project's instructions for matching work: what this epic is about, where its code goes, conventions.">
                        <Textarea aria-label="Instructions" rows={5} maxLength={20000} value={instructions} placeholder="This epic migrates checkout to the new payment API. Code goes in acme/admin-api; keep the old endpoints." onChange={(event) => setInstructions(event.target.value)} />
                    </Section>

                    <Section title="Paths (added to the project's rules)">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <PathList label="Only these paths may change" hint="Added to the project's rules. Empty = no extra rule." value={allowedPaths} onChange={setAllowedPaths} presets={ALLOW_PRESETS} />
                            <PathList label="Never change these" hint="Added to the project's rules." value={blockedPaths} onChange={setBlockedPaths} presets={BLOCK_PRESETS} />
                        </div>
                    </Section>

                    <SwitchField checked={enabled} onChange={setEnabled} label="Settings are on" hint="Settings that are off are kept but never applied." />
                    {error ? <Alert variant="destructive"><AlertTitle>Could not save</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Cancel</Button>
                    <LoadingButton disabled={!valid} loading={create.isPending || update.isPending} onClick={submit}>{setting ? 'Save' : 'Add'}</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
