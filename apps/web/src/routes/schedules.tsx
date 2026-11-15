import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { CalendarClockIcon, PauseIcon, PlayIcon, PlusIcon, SearchIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { ConfirmDialog, EmptyState, ListSkeleton, Notice, PageHeader, SelectField, toast } from '@/components/app/kit';
import { HistorySheet } from '@/components/schedules/history-sheet';
import { ScheduleCard } from '@/components/schedules/schedule-card';
import type { Schedule } from '@/components/schedules/schedule-card';
import { ScheduleDialog } from '@/components/schedules/schedule-dialog';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { MODES } from '@/lib/review-target';
import { EXAMPLES, browserTimezone, exampleForm, filterSchedules, groupSchedules, updateEnabledSequentially } from '@/lib/schedules';
import type { ScheduleFilters, ScheduleForm } from '@/lib/schedules';

export const Route = createFileRoute('/schedules')({
    head: () => ({ meta: [{ title: 'Schedules · Agent Platform' }] }),
    component: SchedulesPage,
});

type DialogState = { schedule: Schedule | null; initial?: ScheduleForm | undefined } | null;

const ENABLED_FILTERS: Array<{ value: ScheduleFilters['enabled']; label: string }> = [
    { value: 'all', label: 'Active and paused' },
    { value: 'active', label: 'Active only' },
    { value: 'paused', label: 'Paused only' },
];

const MODE_FILTERS: Array<{ value: ScheduleFilters['mode']; label: string }> = [
    { value: 'all', label: 'All modes' },
    ...MODES.map((mode) => ({ value: mode.value, label: mode.label })),
];

const EMPTY_FILTERS: ScheduleFilters = { query: '', enabled: 'all', mode: 'all', project: 'all' };

function SchedulesPage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isMember, canWrite } = useAuth();
    const queryClient = useQueryClient();
    const ready = mounted && isMember;
    const list = useQuery({ ...orpc.schedules.list.queryOptions({ input: {} }), enabled: ready, refetchInterval: 30_000 });
    const [dialog, setDialog] = useState<DialogState>(null);
    const [history, setHistory] = useState<Schedule | null>(null);
    const [runningId, setRunningId] = useState<string | null>(null);
    const [filters, setFilters] = useState<ScheduleFilters>(EMPTY_FILTERS);
    const [selected, setSelected] = useState<Set<string>>(() => new Set());

    const refresh = () => void invalidateRouters(queryClient, 'schedules');
    const toggle = useMutation(orpc.schedules.update.mutationOptions({ onSuccess: refresh, onError: (error) => toast.error(error.message) }));
    const remove = useMutation(orpc.schedules.remove.mutationOptions({ onSuccess: () => { toast.success('Schedule deleted'); refresh(); }, onError: (error) => toast.error(error.message) }));
    const duplicate = useMutation(orpc.schedules.duplicate.mutationOptions({
        onSuccess: (result) => { toast.success(`Duplicated as “${result.schedule.name}”, paused`); refresh(); },
        onError: (error) => toast.error(error.message),
    }));
    const bulk = useMutation({
        mutationFn: ({ rows, enabled }: { rows: Schedule[]; enabled: boolean }) => updateEnabledSequentially(rows, enabled, (id, on) => orpc.schedules.update.call({ id, enabled: on })),
        onSuccess: (result, variables) => {
            const verb = variables.enabled ? 'Resumed' : 'Paused';
            if (result.failures.length) toast.warning(`${verb} ${result.updated} of ${variables.rows.length}; ${result.failures.map((failure) => failure.name).join(', ')} failed: ${result.failures[0]?.error}`);
            else toast.success(`${verb} ${result.updated} schedule${result.updated === 1 ? '' : 's'}`);
            setSelected(new Set());
            refresh();
        },
        onError: (error) => toast.error(error.message),
    });
    const run = useMutation(
        orpc.schedules.runNow.mutationOptions({
            onSuccess: (result) => {
                if (result.status === 'failed') toast.error(result.message);
                else toast.success(result.status === 'skipped' ? result.message : 'Started');
                refresh();
            },
            onError: (error) => toast.error(error.message),
            onSettled: () => setRunningId(null),
        }),
    );

    const schedules = list.data?.schedules ?? [];
    const projects = useMemo(() => [...new Set(schedules.map((schedule) => schedule.scope).filter((scope): scope is string => Boolean(scope)))].sort(), [schedules]);
    const filtered = useMemo(() => filterSchedules(schedules, filters), [schedules, filters]);
    const { active, paused } = groupSchedules(filtered);
    const selectedSchedules = schedules.filter((schedule) => selected.has(schedule.id));
    const toggleSelected = (id: string) => {
        setSelected((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };
    const renderCard = (schedule: Schedule) => (
        <ScheduleCard
            key={schedule.id}
            schedule={schedule}
            canWrite={canWrite}
            running={runningId === schedule.id}
            selected={selected.has(schedule.id)}
            onSelect={() => toggleSelected(schedule.id)}
            onToggle={(enabled) => toggle.mutate({ id: schedule.id, enabled })}
            onRun={() => { setRunningId(schedule.id); run.mutate({ id: schedule.id }); }}
            onEdit={() => setDialog({ schedule })}
            onDuplicate={() => duplicate.mutate({ id: schedule.id })}
            onDelete={() => remove.mutate({ id: schedule.id })}
            onHistory={() => setHistory(schedule)}
        />
    );

    return (
        <div className="grid gap-6">
            <PageHeader
                title="Schedules"
                description="Run a review, a test or an investigation again and again on a timetable, without anyone starting it."
                actions={<Button disabled={!canWrite} title={canWrite ? undefined : 'Read-only access'} onClick={() => setDialog({ schedule: null })}><PlusIcon />New schedule</Button>}
            />
            {!ready || list.isLoading ? <ListSkeleton rows={3} /> : list.isError ? (
                <Notice tone="err" title="Could not load the schedules">{list.error.message}</Notice>
            ) : !schedules.length ? (
                <div className="grid gap-4">
                    <EmptyState icon={<CalendarClockIcon />} title="Nothing scheduled yet">
                        A schedule starts the same work on a timetable: every Monday morning, every night, the first of the month. Each run is an ordinary job you can open. Start from one of these, then adjust it.
                    </EmptyState>
                    <div className="grid gap-3 md:grid-cols-3">
                        {EXAMPLES.map((example) => (
                            <Card key={example.id}>
                                <CardHeader>
                                    <CardTitle className="text-base">{example.title}</CardTitle>
                                    <CardDescription>{example.blurb}</CardDescription>
                                </CardHeader>
                                <CardContent>
                                    <Button variant="outline" size="sm" disabled={!canWrite} onClick={() => setDialog({ schedule: null, initial: exampleForm(example, browserTimezone()) })}><PlusIcon />Add this schedule</Button>
                                </CardContent>
                            </Card>
                        ))}
                    </div>
                </div>
            ) : (
                <>
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="relative min-w-[220px] flex-1">
                            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                            <Input className="pl-9" placeholder="Search name, project or repository" aria-label="Search schedules" value={filters.query} onChange={(event) => setFilters({ ...filters, query: event.target.value })} />
                        </div>
                        <SelectField small className="w-[170px]" value={filters.enabled} options={ENABLED_FILTERS} onChange={(enabled) => enabled && setFilters({ ...filters, enabled: enabled as ScheduleFilters['enabled'] })} />
                        <SelectField small className="w-[150px]" value={filters.mode} options={MODE_FILTERS} onChange={(mode) => mode && setFilters({ ...filters, mode: mode as ScheduleFilters['mode'] })} />
                        <SelectField small className="w-[200px]" value={filters.project} options={[{ value: 'all', label: 'All projects' }, ...projects.map((project) => ({ value: project, label: project }))]} onChange={(project) => project && setFilters({ ...filters, project })} />
                    </div>

                    {selectedSchedules.length ? (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
                            <span className="text-sm font-medium">{selectedSchedules.length} selected</span>
                            <div className="ml-auto flex flex-wrap gap-2">
                                <ConfirmDialog
                                    title={`Pause ${selectedSchedules.length} schedule${selectedSchedules.length === 1 ? '' : 's'}?`}
                                    description="They keep their settings and history, and no new jobs start until you resume them."
                                    confirmLabel="Pause selected"
                                    onConfirm={() => bulk.mutate({ rows: selectedSchedules, enabled: false })}
                                >
                                    <Button size="sm" variant="outline" disabled={bulk.isPending}><PauseIcon />Pause selected</Button>
                                </ConfirmDialog>
                                <ConfirmDialog
                                    title={`Resume ${selectedSchedules.length} schedule${selectedSchedules.length === 1 ? '' : 's'}?`}
                                    description="Each one starts again at its next scheduled time."
                                    confirmLabel="Resume selected"
                                    onConfirm={() => bulk.mutate({ rows: selectedSchedules, enabled: true })}
                                >
                                    <Button size="sm" variant="outline" disabled={bulk.isPending}><PlayIcon />Resume selected</Button>
                                </ConfirmDialog>
                                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
                            </div>
                        </div>
                    ) : null}

                    {!filtered.length ? (
                        <EmptyState icon={<SearchIcon />} title="Nothing matches these filters" action={<Button variant="outline" size="sm" onClick={() => setFilters(EMPTY_FILTERS)}>Clear the filters</Button>}>
                            Search by name, project or repository, or widen the enabled, mode and project filters.
                        </EmptyState>
                    ) : (
                        <>
                            {active.length ? (
                                <section className="grid gap-3">
                                    <h2 className="text-lg font-semibold tracking-tight">Active</h2>
                                    <div className="grid gap-3 lg:grid-cols-2">{active.map(renderCard)}</div>
                                </section>
                            ) : null}
                            {paused.length ? (
                                <section className="grid gap-3">
                                    <h2 className="text-lg font-semibold tracking-tight">Paused</h2>
                                    <div className="grid gap-3 lg:grid-cols-2">{paused.map(renderCard)}</div>
                                </section>
                            ) : null}
                        </>
                    )}
                </>
            )}
            {dialog ? <ScheduleDialog key={dialog.schedule?.id ?? 'new'} schedule={dialog.schedule} initial={dialog.initial} onClose={() => setDialog(null)} /> : null}
            {history ? <HistorySheet scheduleId={history.id} name={history.name} onClose={() => setHistory(null)} /> : null}
        </div>
    );
}
