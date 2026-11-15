import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { Field, LoadingButton, Notice, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { compareEnvironments } from '@/lib/environment-form';
import { MODES, TARGET_KINDS } from '@/lib/review-target';
import type { ReviewMode, TargetFields, TargetKind } from '@/lib/review-target';
import { buildScheduleInput, emptyForm, browserTimezone, scheduleToForm } from '@/lib/schedules';
import type { Overlap, ScheduleForm } from '@/lib/schedules';
import { TargetFieldsInput } from './target-fields';
import { TimezoneSelect } from './timezone-select';
import { WhenPicker } from './when-picker';

type Schedule = InferContractRouterOutputs<AppContract>['schedules']['list']['schedules'][number];

/** The playbooks contract may not exist in every build: look at the generated client at runtime. */
const hasPlaybooks = typeof (orpc as unknown as { playbooks?: { list?: { queryOptions?: unknown } } }).playbooks?.list?.queryOptions === 'function';

function usePlaybookOptions(enabled: boolean): Array<{ value: string; label: string }> {
    const query = useQuery({
        ...(hasPlaybooks ? orpc.playbooks.list.queryOptions({ input: {} }) : { queryKey: ['playbooks-unavailable'], queryFn: async () => ({ playbooks: [] as Array<{ id: string; name: string; enabled: boolean }> }) }),
        enabled: enabled && hasPlaybooks,
    });
    return (query.data?.playbooks ?? []).filter((playbook) => playbook.enabled).map((playbook) => ({ value: playbook.id, label: playbook.name }));
}

/** Create a schedule (blank, or filled from an example) or edit one. */
export function ScheduleDialog({ schedule, initial, onClose }: { schedule: Schedule | null; initial?: ScheduleForm | undefined; onClose: () => void }) {
    const queryClient = useQueryClient();
    const editing = schedule !== null;
    const [form, setForm] = useState<ScheduleForm>(() => (schedule ? scheduleToForm(schedule) : (initial ?? emptyForm(browserTimezone()))));
    const [problem, setProblem] = useState('');
    const set = (patch: Partial<ScheduleForm>) => {
        setForm((current) => ({ ...current, ...patch }));
        setProblem('');
    };
    const setFields = (patch: Partial<TargetFields>) => set({ fields: { ...form.fields, ...patch } });

    const scopes = useQuery(orpc.codeHost.scopes.queryOptions({ input: {} }));
    const overview = useQuery(orpc.environments.overview.queryOptions({ input: {} }));
    const playbooks = usePlaybookOptions(true);

    const places = scopes.data?.scopes ?? [];
    const severalPlatforms = new Set(places.map((place) => place.platform)).size > 1;
    const key = (place: { platform: string; id: string }) => `${place.platform}\u0000${place.id}`;
    const placeKey = form.place ? key(form.place) : '';
    const environments = (overview.data?.environments ?? []).filter((entry) => entry.status !== 'retired').sort(compareEnvironments);

    const done = () => {
        void invalidateRouters(queryClient, 'schedules');
        onClose();
    };
    const create = useMutation(orpc.schedules.create.mutationOptions({ onSuccess: () => { toast.success('Schedule created'); done(); }, onError: (error) => toast.error(error.message) }));
    const update = useMutation(orpc.schedules.update.mutationOptions({ onSuccess: () => { toast.success('Schedule saved'); done(); }, onError: (error) => toast.error(error.message) }));
    const saving = create.isPending || update.isPending;

    const submit = () => {
        const built = buildScheduleInput(form);
        if ('error' in built) return setProblem(built.error);
        // Explicit nulls clear what an edit no longer uses (for example the repository after picking a project).
        const body = { ...built.input, scope: built.input.scope ?? null, repository: built.input.repository ?? null, instruction: built.input.instruction ?? null, environment: built.input.environment ?? null, playbookId: built.input.playbookId ?? null };
        if (schedule) update.mutate({ id: schedule.id, ...body });
        else create.mutate(body);
    };

    const modeInfo = MODES.find((entry) => entry.value === form.mode);

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{editing ? 'Edit schedule' : 'New schedule'}</DialogTitle>
                    <DialogDescription>Run the same review, test or investigation again and again, without anyone starting it.</DialogDescription>
                </DialogHeader>

                <div className="grid gap-5">
                    <TextField label="Name" maxLength={120} placeholder="Weekly dependency review" value={form.name} onChange={(name) => set({ name })} />

                    <section className="grid gap-4">
                        <h3 className="text-sm font-semibold">What to run</h3>
                        <Field label="What should the agent do?" hint={modeInfo?.hint}>
                            <ToggleGroup type="single" variant="outline" value={form.mode} className="flex-wrap" onValueChange={(value) => value && set({ mode: value as ReviewMode })}>
                                {MODES.map((entry) => <ToggleGroupItem key={entry.value} value={entry.value}>{entry.label}</ToggleGroupItem>)}
                            </ToggleGroup>
                        </Field>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <SelectField
                                label="Project"
                                value={placeKey}
                                placeholder={scopes.isLoading ? 'Loading…' : 'Choose a project'}
                                clearLabel="None, I will type a repository"
                                options={places.map((entry) => ({ value: key(entry), label: severalPlatforms ? `${entry.platformName} · ${entry.label}` : entry.label }))}
                                onChange={(value) => set({ place: places.find((entry) => key(entry) === value) ? { platform: places.find((entry) => key(entry) === value)!.platform, id: places.find((entry) => key(entry) === value)!.id } : undefined })}
                            />
                            {!form.place ? (
                                <TextField label="Or a repository" hint="owner/name, or platform:owner/name." placeholder="owner/name" value={form.repository} onChange={(repository) => set({ repository })} />
                            ) : (
                                <p className="self-end pb-2 text-xs text-muted-foreground">The code repository comes from the project’s binding.</p>
                            )}
                        </div>
                        <Field label="What is it about?">
                            <ToggleGroup type="single" variant="outline" value={form.kind} className="flex-wrap" onValueChange={(value) => value && set({ kind: value as TargetKind })}>
                                {TARGET_KINDS.map((target) => <ToggleGroupItem key={target.value} value={target.value}>{target.label}</ToggleGroupItem>)}
                            </ToggleGroup>
                        </Field>
                        <TargetFieldsInput kind={form.kind} fields={form.fields} onChange={setFields} />
                        <Field label="Instruction" hint={form.kind === 'task' ? 'Required: describe the task.' : 'Optional. Anything the agent should know or do each time.'}>
                            <Textarea rows={3} maxLength={4000} value={form.instruction} onChange={(event) => set({ instruction: event.target.value })} />
                        </Field>
                        {form.mode === 'test' ? (
                            <SelectField
                                label="Environment"
                                value={form.environment}
                                clearLabel="Let the agent choose"
                                options={environments.map((entry) => ({ value: entry.name, label: `${entry.name} · ${entry.kind}${entry.protected ? ' (protected, read-only)' : ''}` }))}
                                onChange={(environment) => set({ environment })}
                            />
                        ) : null}
                        {hasPlaybooks && playbooks.length ? (
                            <>
                                <SelectField label="Playbook (optional)" hint="Run a playbook instead of the request above." value={form.playbookId} clearLabel="No playbook" options={playbooks} onChange={(playbookId) => set({ playbookId })} />
                                {form.playbookId ? (
                                    <Field label="Playbook variables" hint="One name=value per line.">
                                        <Textarea rows={3} className="font-mono text-xs" value={form.variables} placeholder="environment=staging" onChange={(event) => set({ variables: event.target.value })} />
                                    </Field>
                                ) : null}
                            </>
                        ) : null}
                    </section>

                    <section className="grid gap-4">
                        <h3 className="text-sm font-semibold">When</h3>
                        <WhenPicker cron={form.cron} timezone={form.timezone} onChange={(cron) => set({ cron })} />
                        <TimezoneSelect value={form.timezone} onChange={(timezone) => set({ timezone })} />
                        <SelectField
                            label="If the previous run is still going"
                            value={form.overlap}
                            options={[{ value: 'skip', label: 'Skip this run' }, { value: 'allow', label: 'Start another run anyway' }]}
                            onChange={(overlap) => overlap && set({ overlap: overlap as Overlap })}
                        />
                        <SwitchField checked={form.enabled} onChange={(enabled) => set({ enabled })} label="Enabled" hint="A paused schedule keeps its settings but does not run." />
                    </section>

                    {problem ? <Notice tone="err">{problem}</Notice> : null}
                </div>

                <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={onClose}>Cancel</Button>
                    <LoadingButton loading={saving} onClick={submit}>{editing ? 'Save' : 'Create schedule'}</LoadingButton>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
