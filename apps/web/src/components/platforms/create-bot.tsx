import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, LoadingButton, Notice, SwitchField, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ConnectForm } from './connect-form';
import type { HostStatus } from './types';

function useDebounced<T>(value: T, ms = 350): T {
    const [debounced, setDebounced] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setDebounced(value), ms);
        return () => clearTimeout(timer);
    }, [value, ms]);
    return debounced;
}

/** Create a new bot, or (when the platform allows it) connect one that already exists. A platform may offer either or both. */
export function BotSetup({ status, disabled, compact, onConnected }: { status: HostStatus | undefined; disabled?: boolean; compact?: boolean; onConnected: (warnings: string[]) => void }) {
    const canCreate = Boolean(status?.canCreateBot);
    const canConnect = Boolean(status?.connect);
    const [chosen, setMode] = useState<'create' | 'connect'>(canCreate ? 'create' : 'connect');
    // Only offer what the platform can do; a stale choice from another platform falls back.
    const mode = chosen === 'create' && !canCreate ? 'connect' : chosen === 'connect' && !canConnect ? 'create' : chosen;
    const name = status?.plugin.name ?? 'This platform';
    const choices = [
        { id: 'create' as const, title: 'Create a new bot', body: `${name} makes a new App for you and you approve it there. Best for a first install.` },
        { id: 'connect' as const, title: 'Use an existing bot', body: 'Reconnect an App you already have: after a reset, a lost key, or one made by hand. You will pick it and give it a key.' },
    ];
    return (
        <div className="grid gap-4">
            {canCreate && canConnect ? (
                <div role="radiogroup" aria-label="How to set up the bot" className="grid gap-3 sm:grid-cols-2">
                    {choices.map((choice) => (
                        <button
                            key={choice.id}
                            type="button"
                            role="radio"
                            aria-checked={mode === choice.id}
                            onClick={() => setMode(choice.id)}
                            className={cn('rounded-lg border bg-card p-4 text-left transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', mode === choice.id && 'border-primary ring-3 ring-primary/20')}
                        >
                            <p className="font-medium">{choice.title}</p>
                            <p className="mt-1 text-sm text-muted-foreground">{choice.body}</p>
                        </button>
                    ))}
                </div>
            ) : null}
            {mode === 'connect' && status?.connect ? (
                <ConnectForm platform={status.plugin.id} connect={status.connect} pluginName={status.plugin.name} disabled={disabled} onConnected={onConnected} />
            ) : canCreate ? (
                <CreateBot platform={status?.plugin.id} pluginName={name} disabled={disabled} compact={compact} />
            ) : (
                <Notice tone="info" title={`${name} cannot be set up from here`}>There is nothing to create or connect for this platform.</Notice>
            )}
        </div>
    );
}

/** Optional GitHub surfaces an operator can request when the App is created. Updating them later means changing the App. */
const GITHUB_FEATURES: Array<{ id: string; label: string; hint: string }> = [
    { id: 'projects', label: 'Projects (v2)', hint: 'Read organization project boards for board-scoped policies.' },
    { id: 'actions', label: 'Actions workflows', hint: 'Read and re-run workflow runs, and follow checks.' },
    { id: 'deployments', label: 'Deployments', hint: 'Read deployment status and manage environments.' },
    { id: 'security', label: 'Security alerts', hint: 'Code scanning, Dependabot and secret scanning alerts.' },
    { id: 'discussions', label: 'Discussions', hint: 'Read discussions and turn them into work.' },
    { id: 'packages', label: 'Packages', hint: 'Read package registries linked to the org.' },
    { id: 'members', label: 'Members and teams', hint: 'Read organization members, teams and membership.' },
    { id: 'merge-queue', label: 'Merge queue', hint: 'Follow merge-group checks.' },
    { id: 'pages', label: 'Pages', hint: 'Follow documentation site builds.' },
    { id: 'releases', label: 'Releases', hint: 'Read and react to published releases.' },
    { id: 'statuses', label: 'Commit statuses', hint: 'Read and write classic commit statuses.' },
    { id: 'rulesets', label: 'Branch protection', hint: 'Read branch protection rules and rulesets.' },
];

/** The one place a name is typed: it becomes the App name and the @handle people tag. */
function CreateBot({ platform, pluginName, disabled, compact }: { platform?: string; pluginName: string; disabled?: boolean; compact?: boolean }) {
    const [name, setName] = useState('');
    const [owner, setOwner] = useState('');
    const [features, setFeatures] = useState<string[]>([]);
    const debounced = useDebounced(name.trim());
    const check = useQuery({
        ...orpc.codeHost.botCheckName.queryOptions({ input: { platform, name: debounced } }),
        enabled: debounced.length > 0,
    });
    const registration = useMutation(orpc.codeHost.startRegistration.mutationOptions({ onError: (error) => toast.error(error.message) }));
    const toggle = (id: string) => setFeatures((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));

    const settled = name.trim() === debounced && !check.isFetching;
    const result = settled && debounced ? check.data : undefined;
    const valid = Boolean(result?.ok) && result?.available !== false;
    // Only a validated name is previewed as a handle; otherwise show a neutral placeholder.
    const slug = result?.ok && result.slug ? result.slug : 'your-bot';

    const hint = !name.trim() ? (
        <>Letters, digits and dashes, for example <code>atlas</code> or <code>forge</code>.</>
    ) : !settled ? (
        'Checking availability…'
    ) : result?.ok && result.available === true ? (
        <span className="text-success">Available</span>
    ) : result?.ok && result.available === undefined ? (
        'Looks valid (could not confirm availability right now).'
    ) : (
        <span className="text-destructive">{result?.reason ?? 'Invalid name'}</span>
    );

    const form = (
        <div className="grid max-w-md gap-4">
            <Field label="Bot name" htmlFor="bot-name" hint={hint}>
                <Input id="bot-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={34} autoFocus={!compact} disabled={disabled} aria-invalid={Boolean(result && !valid)} />
            </Field>
            <Field
                label="Owner (organization or user)"
                htmlFor="bot-owner"
                hint={<span>Leave empty to create the App under your own account. Type an organization login to create it there; GitHub asks its owners to confirm. <a className="underline underline-offset-4" href="https://github.com/settings/organizations" target="_blank" rel="noreferrer">Your organizations</a>.</span>}
            >
                <Input id="bot-owner" value={owner} onChange={(event) => setOwner(event.target.value)} placeholder="acme" maxLength={39} disabled={disabled} spellCheck={false} />
            </Field>
            <div className="flex flex-wrap gap-2">
                <Badge>@{slug}</Badge>
                <Badge variant="secondary">label: {slug}</Badge>
                <Badge variant="secondary">label: {slug}-review</Badge>
                {owner.trim() ? <Badge variant="outline">org: {owner.trim()}</Badge> : null}
            </div>
            <details className="rounded-lg border p-3">
                <summary className="cursor-pointer text-sm font-medium">Optional GitHub capabilities {features.length ? <span className="text-muted-foreground">· {features.length} selected</span> : null}</summary>
                <p className="mt-1 text-xs text-muted-foreground">Each one adds permissions and events to the App. GitHub asks the organization to approve them; changing them later requires updating the App and re-installing it.</p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {GITHUB_FEATURES.map((feature) => (
                        <SwitchField key={feature.id} checked={features.includes(feature.id)} disabled={disabled} onChange={() => toggle(feature.id)} label={feature.label} hint={feature.hint} />
                    ))}
                </div>
            </details>
            {registration.isError ? <Notice tone="err" title="Could not start the registration">{registration.error.message}</Notice> : null}
            <div>
                <LoadingButton size="lg" disabled={disabled || !valid} loading={registration.isPending} onClick={() => registration.mutate({ platform, botName: name.trim(), ...(owner.trim() ? { owner: owner.trim() } : {}), features: features.length ? features : undefined })}>
                    Create bot
                </LoadingButton>
            </div>
            <p className="text-xs text-muted-foreground">You will be sent to the code host to confirm. Nothing is created until you approve, and the credentials come straight back to this platform, encrypted.</p>
        </div>
    );

    return (
        <>
            {compact ? (
                form
            ) : (
                <Card className="mx-auto w-full max-w-3xl">
                    <CardHeader>
                        <CardTitle>Name your bot</CardTitle>
                        <CardDescription>This becomes its {pluginName} App name and the handle teammates tag, like a colleague.</CardDescription>
                    </CardHeader>
                    <CardContent>{form}</CardContent>
                </Card>
            )}
            <RegistrationForm setup={registration.data} />
        </>
    );
}

/** Hidden form the browser POSTs to the code host to start registration (the host decides what the fields are). */
function RegistrationForm({ setup }: { setup?: { action: string; fields: Record<string, string> } }) {
    const ref = useRef<HTMLFormElement>(null);
    useEffect(() => {
        if (setup && ref.current) ref.current.submit();
    }, [setup]);
    if (!setup) return null;
    return (
        <form ref={ref} action={setup.action} method="post">
            {Object.entries(setup.fields).map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
            ))}
        </form>
    );
}
