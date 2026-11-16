import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { DownloadIcon, SearchIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, ListSkeleton, Notice, PageHeader, SelectField, toast } from '@/components/app/kit';
import { AuditPanel } from '@/components/settings/audit-panel';
import { AutomationsPanel } from '@/components/settings/automations-panel';
import { CiInvestigations } from '@/components/settings/ci-investigations';
import { downloadSettings } from '@/components/settings/export';
import { countSettings, filterSettingGroups } from '@/components/settings/filter';
import { NotificationPreferences } from '@/components/settings/notification-preferences';
import { SettingRow } from '@/components/settings/setting-row';
import { StoragePanel } from '@/components/settings/storage-panel';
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
    const [query, setQuery] = useState('');
    const searchInput = useRef<HTMLInputElement>(null);

    const overview = useQuery({ ...orpc.settings.overview.queryOptions({ input: { scope } }), refetchOnWindowFocus: true });
    const data = overview.data;
    const projectTitle = data?.projects.find((project) => project.value === scope)?.label ?? null;
    const groups = filterSettingGroups(visibleGroups(data, scope), query, scope, projectTitle);
    const matches = countSettings(groups);
    const searching = Boolean(query.trim());
    const all = (data?.groups ?? []).flatMap((group) => group.settings);
    const refresh = () => queryClient.invalidateQueries({ predicate: (query) => Array.isArray(query.queryKey[0]) && query.queryKey[0][0] === 'settings' });

    // "/" focuses the filter from anywhere on the page; Escape clears it while the field has focus.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && document.activeElement === searchInput.current) {
                setQuery('');
                return;
            }
            if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
            event.preventDefault();
            searchInput.current?.focus();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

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
            <PageHeader
                title="Settings"
                description="How the platform behaves, in one place. Anything not set here follows the environment default, then the built-in one."
                actions={
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={!data}
                        onClick={() => {
                            if (!data) return;
                            downloadSettings(data, scope);
                            toast.success('Settings downloaded');
                        }}
                    >
                        <DownloadIcon />Download settings
                    </Button>
                }
            />
            {!isAdmin ? <Notice tone="info">You can look at the settings; only an administrator can change them.</Notice> : null}
            {overview.isLoading ? <ListSkeleton rows={5} /> : overview.isError || !data ? (
                <Notice tone="err" title="Could not load the settings">{overview.error instanceof Error ? overview.error.message : 'Try again in a moment.'}</Notice>
            ) : (
                <>
                    <div className="flex flex-wrap items-center gap-3" role="search">
                        <div className="relative w-full max-w-md">
                            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                            <Input
                                ref={searchInput}
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder="Find a setting by key, label, description or source…"
                                aria-label="Find a setting"
                                className="pr-16 pl-8"
                            />
                            {query ? (
                                <Button type="button" size="icon-xs" variant="ghost" className="absolute top-1/2 right-1.5 -translate-y-1/2" aria-label="Clear the filter" onClick={() => { setQuery(''); searchInput.current?.focus(); }}>
                                    <XIcon />
                                </Button>
                            ) : (
                                <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border px-1.5 py-0.5 text-[11px] text-muted-foreground">/</kbd>
                            )}
                        </div>
                        <p className="text-xs text-muted-foreground" aria-live="polite">
                            {searching ? (matches ? `${matches} ${matches === 1 ? 'setting' : 'settings'} match` : 'No setting matches') : 'Searches keys, labels, descriptions and where each value comes from.'}
                        </p>
                    </div>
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
                        <StoragePanel canWrite={isAdmin} />
                        <AutomationsPanel />
                        <NotificationPreferences />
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
                        {searching && !groups.length ? (
                            <EmptyState icon={<SearchIcon />} title={`No setting matches “${query.trim()}”`} action={<Button variant="outline" size="sm" onClick={() => { setQuery(''); searchInput.current?.focus(); }}>Clear the filter</Button>}>
                                Try a key, a label, or where the value comes from: environment, project or built-in.
                            </EmptyState>
                        ) : !searching && !groups.length ? (
                            <EmptyState title="Nothing to set here">No settings can be set for this scope.</EmptyState>
                        ) : null}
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
                        {searching || scope === GLOBAL_SCOPE ? null : <CiInvestigations scope={scope} />}
                        {searching ? null : <AuditPanel settings={all} />}
                    </div>
                </div>
                </>
            )}
        </div>
    );
}
