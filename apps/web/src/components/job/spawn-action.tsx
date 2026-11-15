import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { GitForkIcon } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { LoadingButton, SelectField, toast } from '@/components/app/kit';
import type { JobDetail } from '@/components/session/use-job-session';
import { invalidateRouters, orpc } from '@/lib/api';
import { ROLE_LABEL } from '@/lib/format';
import { ActionButton, Tip } from './tip';
import { useRepoConfig } from './use-repo-config';

type Role = keyof typeof ROLE_LABEL;

/** Why the action is off, in words, or null when it is available. */
function reasonOff(job: JobDetail, canWrite: boolean, loading: boolean, allowed: boolean) {
    if (job.parentJobId) return { text: 'A sub-agent cannot start sub-agents.', link: false };
    if (loading) return { text: 'Checking the repository policy…', link: false };
    if (!allowed) return { text: 'Sub-agents are off for this repository.', link: true };
    if (!canWrite) return { text: 'Read-only access.', link: false };
    return null;
}

function SpawnForm({ job, allowedRepositories, canWrite, onDone }: { job: JobDetail; allowedRepositories: string[]; canWrite: boolean; onDone: () => void }) {
    const queryClient = useQueryClient();
    const [repository, setRepository] = useState(job.sourceScope);
    const [number, setNumber] = useState<number | ''>('');
    const [role, setRole] = useState<Role | ''>('');
    const items = useQuery(orpc.agentJobs.assignItems.queryOptions({ input: { platform: job.sourcePlugin, repositoryFullName: repository, kind: 'issue' } }));
    const spawn = useMutation(
        orpc.agentJobs.spawn.mutationOptions({
            onSuccess: (result) => {
                if (result.spawned) {
                    toast.success('Sub-agent started');
                    void invalidateRouters(queryClient, 'agentJobs');
                    onDone();
                } else toast.error(result.reason ?? 'Not started');
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    // Only what the target repository's policies allow (the server checks again).
    const eligible = (items.data?.items ?? []).filter((item) => item.eligible);
    const chosen = eligible.find((item) => item.number === number);
    return (
        <div className="grid gap-3">
            <div>
                <p className="text-sm font-medium">Start a sub-agent</p>
                <p className="text-xs text-muted-foreground">Delegate another issue to a separate agent.</p>
            </div>
            <SelectField label="Where" value={repository} options={allowedRepositories.map((name) => ({ value: name, label: name }))} onChange={(value) => { setRepository(value || job.sourceScope); setNumber(''); }} />
            {items.isLoading ? <Skeleton className="h-9" /> : !eligible.length ? (
                <p className="text-sm text-muted-foreground">{items.data?.items.length ? 'The policies keep the bot off every open issue there.' : 'No open issues there.'}</p>
            ) : (
                <SelectField label="Issue" value={number} placeholder="Choose an issue…" options={eligible.map((item) => ({ value: item.number, label: `${item.ref} · ${item.title}` }))} onChange={setNumber} />
            )}
            <SelectField label="Role" value={role} clearLabel="Default for the project" options={Object.entries(ROLE_LABEL).map(([value, label]) => ({ value: value as Role, label }))} onChange={setRole} />
            <div>
                <LoadingButton disabled={!canWrite || !chosen} loading={spawn.isPending} onClick={() => chosen && spawn.mutate({ parentJobId: job.id, repositoryFullName: repository, issueNumber: chosen.number, title: chosen.title, ...(role ? { role: role as never } : {}) })}>
                    Start sub-agent
                </LoadingButton>
            </div>
        </div>
    );
}

/**
 * Start a sub-agent on a real issue. Off (and saying why, with a link to the policy) unless the repository policy allows it and this
 * job is not itself a sub-agent. The button stays focusable and opens the explanation, so touch screens get it too.
 */
export function SpawnAction({ job, canWrite }: { job: JobDetail; canWrite: boolean }) {
    const [open, setOpen] = useState(false);
    const { configs, config } = useRepoConfig(job);
    const allowedRepositories = [job.sourceScope, ...(config?.scopeRepositories ?? [])];
    const off = reasonOff(job, canWrite, configs.isLoading, Boolean(config?.createSubAgents));
    const explanation = off ? (
        <span>{off.text}{off.link ? <> Turn them on under <Link to="/repositories" className="underline underline-offset-4">Policies</Link>.</> : null}</span>
    ) : null;
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <Tip label={explanation ?? 'Start a sub-agent'}>
                <PopoverTrigger asChild>
                    <ActionButton icon={<GitForkIcon />} label="Sub-agent" aria-disabled={off ? true : undefined} className={off ? 'opacity-50' : undefined} />
                </PopoverTrigger>
            </Tip>
            <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))]">
                {off ? <p className="text-sm text-muted-foreground" role="status">{explanation}</p> : <SpawnForm job={job} allowedRepositories={allowedRepositories} canWrite={canWrite} onDone={() => setOpen(false)} />}
            </PopoverContent>
        </Popover>
    );
}
