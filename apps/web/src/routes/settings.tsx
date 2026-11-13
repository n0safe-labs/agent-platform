import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { EmptyState, ListSkeleton, Notice, PageHeader, SelectField, toast } from '@/components/app/kit';
import { AuditPanel } from '@/components/settings/audit-panel';
import { SettingRow } from '@/components/settings/setting-row';
import { orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { GLOBAL_SCOPE, groupAnchor, visibleGroups, type SettingValue } from '@/lib/settings';

export const Route = createFileRoute('/settings')({
    head: () => ({ meta: [{ title: 'Settings · Agent Platform' }] }),
    component: SettingsPage,
});

function SettingsPage() {
    const { isAdmin } = useAuth();
    const queryClient = useQueryClient();
    const [scope, setScope] = useState(GLOBAL_SCOPE);
    const [active, setActive] = useState<string | null>(null);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [savingKey, setSavingKey] = useState<string | null>(null);

    const overview = useQuery({ ...orpc.settings.overview.queryOptions({ input: { scope } }), refetchOnWindowFocus: true });
    const data = overview.data;
    const groups = visibleGroups(data, scope);
    const all = (data?.groups ?? []).flatMap((group) => group.settings);
    const projectTitle = data?.projects.find((project) => project.value === scope)?.label ?? null;
    const refresh = () => queryClient.invalidateQueries({ predicate: (query) => Array.isArray(query.queryKey[0]) && query.queryKey[0][0] === 'settings' });

    const save = useMutation({
        mutationFn: (input: { key: string; value: SettingValue }) => orpc.settings.set.call({ key: input.key, scope, value: input.value }),
        onMutate: (input) => {
            setSavingKey(input.key);
            setErrors((current) => ({ ...current, [input.key]: '' }));
        },
        onSuccess: (_result, input) => {
            toast.success('Saved');
            void refresh();
            return input;
        },
        onError: (error, input) => setErrors((current) => ({ ...current, [input.key]: error instanceof Error ? error.message : 'Could not save' })),
        onSettled: () => setSavingKey(null),
    });
    const reset = useMutation({
        mutationFn: (key: string) => orpc.settings.reset.call({ key, scope }),
        onMutate: (key) => setSavingKey(key),
        onSuccess: () => {
            toast.success('Back to the inherited value');
            void refresh();
        },
        onError: (error, key) => setErrors((current) => ({ ...current, [key]: error instanceof Error ? error.message : 'Could not reset' })),
        onSettled: () => setSavingKey(null),
    });

    const jump = (name: string) => {
        setActive(name);
        document.getElementById(groupAnchor(name))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    return (
        <div className="grid gap-6">
            <PageHeader title="Settings" description="How the platform behaves, in one place. Anything not set here follows the environment default, then the built-in one." />
            {!isAdmin ? <Notice tone="info">You can look at the settings; only an administrator can change them.</Notice> : null}
            {overview.isLoading ? <ListSkeleton rows={5} /> : overview.isError || !data ? (
                <Notice tone="err" title="Could not load the settings">{overview.error instanceof Error ? overview.error.message : 'Try again in a moment.'}</Notice>
            ) : (
                <div className="grid gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
                    <nav aria-label="Setting groups" className="lg:sticky lg:top-4 lg:self-start">
                        <div className="lg:hidden">
                            <SelectField value={active ?? ''} placeholder="Jump to a group" options={groups.map((group) => ({ value: group.name, label: group.name }))} onChange={(next) => next && jump(next)} />
                        </div>
                        <ul className="hidden gap-1 lg:grid">
                            {groups.map((group) => (
                                <li key={group.name}>
                                    <button type="button" onClick={() => jump(group.name)} className={`w-full rounded-md px-3 py-1.5 text-left text-sm hover:bg-muted ${active === group.name ? 'bg-muted font-medium' : 'text-muted-foreground'}`}>
                                        {group.name}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </nav>
                    <div className="grid min-w-0 gap-8">
                        <div className="grid gap-1 rounded-lg border p-4">
                            <SelectField
                                label="Applies to"
                                value={scope}
                                options={[{ value: GLOBAL_SCOPE, label: 'Everywhere' }, ...data.projects.map((project) => ({ value: project.value, label: `Project ${project.label}` }))]}
                                onChange={(next) => setScope(next || GLOBAL_SCOPE)}
                                hint={scope === GLOBAL_SCOPE ? 'Choose a project to override the few settings that can differ per project.' : 'Only settings that can differ per project are shown. Greyed values are inherited from everywhere.'}
                            />
                            {data.projectsError ? <p className="text-xs text-amber-600 dark:text-amber-400">{data.projectsError}</p> : null}
                        </div>
                        {!groups.length ? <EmptyState title="Nothing to set here">No settings can be set for this scope.</EmptyState> : null}
                        {groups.map((group) => (
                            <section key={group.name} id={groupAnchor(group.name)} className="scroll-mt-4">
                                <h2 className="mb-1 text-lg font-semibold">{group.name}</h2>
                                <div>
                                    {group.settings.map((setting) => (
                                        <SettingRow
                                            key={setting.key}
                                            setting={setting}
                                            scope={scope}
                                            projectTitle={projectTitle}
                                            canEdit={isAdmin}
                                            saving={savingKey === setting.key}
                                            serverError={errors[setting.key] || null}
                                            onSave={(value) => save.mutate({ key: setting.key, value })}
                                            onReset={() => reset.mutate(setting.key)}
                                        />
                                    ))}
                                </div>
                            </section>
                        ))}
                        <AuditPanel settings={all} />
                    </div>
                </div>
            )}
        </div>
    );
}
