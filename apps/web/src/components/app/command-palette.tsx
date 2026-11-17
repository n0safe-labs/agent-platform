import { Fragment, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import { harnessSpecSchema, workflowSpecSchema } from '@agent-platform/api-contracts';
import type { AppContract } from '@agent-platform/api-contracts';
import {
    ArrowUpRightIcon,
    BriefcaseIcon,
    CalendarClockIcon,
    FileTextIcon,
    FlaskConicalIcon,
    FolderGit2Icon,
    HistoryIcon,
    InboxIcon,
    ListOrderedIcon,
    MessageSquareIcon,
    MessageSquarePlusIcon,
    MessageSquareTextIcon,
    MonitorIcon,
    MoonIcon,
    PauseIcon,
    PlayIcon,
    SearchIcon,
    SparklesIcon,
    SunIcon,
    TicketIcon,
    UsersIcon,
    WorkflowIcon,
    WrenchIcon,
} from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from '@n0safe-labs/ui/components/shadcn/command';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { toast } from '@/components/app/kit';
import { readRecentSearches, rememberSearch } from '@/components/app/recent-searches';
import { QUEUE_TYPE_LABEL, buildQueue, sortQueue } from '@/components/approvals/queue';
import { DigestDialog } from '@/components/digest/digest-dialog';
import { HandoffDialog } from '@/components/job/failure-actions';
import { LAB_CONSOLES, isInstalled } from '@/components/labs/consoles';
import { invalidateRouters, orpc } from '@/lib/api';
import { jobIdFromPath, openAssistant } from '@/lib/assistant';
import { canExplainFailure, canHandOff, failureExplanationPrompt } from '@/lib/job-actions';
import { useAuth } from '@/lib/auth';
import { relativeTime, stateMeta, TERMINAL_STATES } from '@/lib/format';
import type { DigestPeriod } from '@/lib/digest';
import { keyFromName, KIND_LABEL } from '@/lib/studio';
import { rankPalette } from '@/lib/palette';
import type { PaletteCandidate } from '@/lib/palette';
import { useTheme } from '@/lib/theme';

export const COMMAND_OPEN_EVENT = 'ap-command-open';

/** Open the quick switcher from anywhere (the sidebar button or the keyboard). */
export function openCommandPalette(): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new Event(COMMAND_OPEN_EVENT));
}

type Outputs = InferContractRouterOutputs<AppContract>;
type RecentJob = Outputs['agentJobs']['list']['jobs'][number];
type CurrentJob = Outputs['agentJobs']['get']['job'];

/** Pages with the words people use for them, so the palette finds "diff" and "workflows" as well as the label. */
export const PALETTE_PAGES = [
    { id: 'jobs', label: 'All jobs', to: '/', keywords: ['runs', 'history', 'queue'] },
    { id: 'chat', label: 'Assistant', to: '/chat', keywords: ['chat', 'conversation', 'ask'] },
    { id: 'tool-catalog', label: 'Tool catalogue', to: '/tool-catalog', keywords: ['tools', 'catalog', 'catalogue', 'capabilities', 'permissions', 'native', 'platform'] },
    { id: 'runbooks', label: 'Runbooks', to: '/runbooks', keywords: ['runbook', 'procedure', 'playbook', 'variables', 'supervised'] },
    { id: 'audit', label: 'Audit ledger', to: '/audit', keywords: ['audit', 'grants', 'tool calls', 'policy changes', 'approvals', 'compliance'] },
    { id: 'delivery', label: 'Delivery', to: '/delivery', keywords: ['release', 'readiness', 'security fix', 'preview', 'rollback', 'changeset'] },
    { id: 'board', label: 'Project board', to: '/board', keywords: ['kanban', 'board', 'projects', 'columns', 'swimlanes', 'priority'] },
    { id: 'job-compare', label: 'Compare jobs', to: '/job-compare', keywords: ['diff', 'side by side', 'two runs', 'comparison', 'changes', 'duration'] },
    { id: 'workflow-runs', label: 'Workflow runs', to: '/workflow-runs', keywords: ['workflows', 'executions', 'automation', 'steps', 'gates', 'child jobs'] },
    { id: 'project-notes', label: 'Project notes', to: '/knowledge', keywords: ['notes', 'documentation', 'wiki', 'pages', 'knowledge', 'hand-written'] },
    { id: 'notifications', label: 'Notifications', to: '/notifications', keywords: ['notifications', 'inbox', 'unread', 'mentions', 'failed', 'approvals', 'overdue'] },
    { id: 'activity-feed', label: 'Activity: what needs attention', to: '/activity', keywords: ['notifications', 'failed', 'stuck', 'overdue', 'approvals'] },
    { id: 'approvals', label: 'Inbox: approvals and requests', to: '/approvals', keywords: ['inbox', 'approve', 'decisions'] },
    { id: 'requests', label: 'Agent requests', to: '/requests', keywords: ['budget', 'web access', 'credentials'] },
    { id: 'access', label: 'People and sign-ins', to: '/access', keywords: ['people', 'users', 'tokens', 'members'] },
    { id: 'repositories', label: 'Projects', to: '/repositories', keywords: ['repositories', 'repos', 'policies'] },
    { id: 'settings', label: 'Settings', to: '/settings', keywords: ['configuration', 'preferences', 'environment'] },
] as const;

/** Paths owned by the pages above: the Labs group hides its duplicate entries for them. */
const PALETTE_PATHS = new Set<string>(PALETTE_PAGES.map((entry) => entry.to));

/** A real dashboard entity the palette can open; `to` is its route. */
interface EntityHit extends PaletteCandidate {
    to: string;
}

/** Labs consoles known to this build: the hub plus the installed catalogue entries. */
type LabEntry = { id: string; label: string; to: string; installed: boolean };

const HARNESS_STARTER = harnessSpecSchema.parse({
    id: 'new-harness',
    name: 'New harness',
    version: '1.0.0',
    description: '',
    phases: [{ id: 'work', name: 'Work', role: 'implementer', prompt: 'Do the task.' }],
});

const WORKFLOW_STARTER = workflowSpecSchema.parse({
    id: 'new-workflow',
    name: 'New workflow',
    version: 1,
    description: '',
    trigger: { kind: 'manual', detail: null },
    steps: [{ id: 'work', kind: 'agent', prompt: 'Do the task.' }],
});

const PRIORITIES = [
    { value: 10, label: 'High' },
    { value: 0, label: 'Normal' },
    { value: -10, label: 'Low' },
] as const;

/** Ctrl/Cmd+P: jump to any page, a recent job or a conversation; ask the assistant; start a new chat. */
export function CommandPalette() {
    const navigate = useNavigate();
    const router = useRouter();
    const location = useLocation();
    const currentJobId = jobIdFromPath(location.pathname);
    const { choice, setChoice } = useTheme();
    const { canWrite, isAdmin, isMember } = useAuth();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [term, setTerm] = useState('');
    const [debounced, setDebounced] = useState('');
    const [selectedJob, setSelectedJob] = useState<RecentJob | null>(null);
    const [steerTarget, setSteerTarget] = useState<RecentJob | null>(null);
    const [steerText, setSteerText] = useState('');
    const [handoffTarget, setHandoffTarget] = useState<CurrentJob | null>(null);
    const [digestOpen, setDigestOpen] = useState(false);
    const [digestPeriod, setDigestPeriod] = useState<DigestPeriod>('day');
    const [recent, setRecent] = useState<string[]>([]);

    const conversations = useQuery({ ...orpc.assistant.conversations.queryOptions({ input: {} }), enabled: open });
    const currentJob = useQuery({ ...orpc.agentJobs.get.queryOptions({ input: { jobId: currentJobId ?? '' } }), enabled: open && Boolean(currentJobId), retry: false });
    const jobs = useQuery({ ...orpc.agentJobs.list.queryOptions({ input: { limit: 20, ...(debounced.length >= 2 ? { query: debounced } : {}) } }), enabled: open });
    const messages = useQuery({
        ...orpc.assistant.search.queryOptions({ input: { query: debounced, limit: 12 } }),
        enabled: open && debounced.length >= 2,
        retry: false,
    });
    const documents = useQuery({ ...orpc.documents.list.queryOptions({ input: {} }), enabled: open, retry: false });
    const scopes = useQuery({ ...orpc.codeHost.scopes.queryOptions({ input: {} }), enabled: open && isMember, retry: false });
    const playbooks = useQuery({ ...orpc.playbooks.list.queryOptions({ input: {} }), enabled: open && isMember, retry: false });
    const users = useQuery({ ...orpc.auth.usersList.queryOptions({ input: {} }), enabled: open && isAdmin, retry: false });

    const repositories = useQuery({
        ...orpc.projects.listAccessRequests.queryOptions({ input: { status: 'all' } }),
        enabled: open && isMember && isAdmin,
        retry: false,
    });
    const capabilities = useQuery({
        ...orpc.capabilities.overview.queryOptions({ input: {} }),
        enabled: open && isMember,
        retry: false,
    });
    const people = useQuery({
        ...orpc.auth.requestsList.queryOptions({ input: {} }),
        enabled: open && isMember && isAdmin,
        retry: false,
    });
    const environments = useQuery({
        ...orpc.environments.overview.queryOptions({ input: {} }),
        enabled: open && isMember,
        retry: false,
    });

    const refreshJobs = () => void invalidateRouters(queryClient, 'agentJobs');
    const pause = useMutation(orpc.agentJobs.pause.mutationOptions({
        onSuccess: ({ job }) => { setSelectedJob(job); toast.success(job.state === 'QUEUED' ? 'Paused before it starts' : 'Pause requested: the agent is told to stop safely'); refreshJobs(); },
        onError: (error) => toast.error(error.message),
    }));
    const resume = useMutation(orpc.agentJobs.resume.mutationOptions({
        onSuccess: ({ job }) => { setSelectedJob(job); toast.success('Resumed'); refreshJobs(); },
        onError: (error) => toast.error(error.message),
    }));
    const priority = useMutation(orpc.agentJobs.setPriority.mutationOptions({
        onSuccess: ({ job }) => { setSelectedJob(job); toast.success(`Priority set to ${job.priority ?? 0}`); refreshJobs(); },
        onError: (error) => toast.error(error.message),
    }));
    const steer = useMutation(orpc.agentJobs.steer.mutationOptions({
        onSuccess: () => { toast.success('Note sent to the agent'); setSteerTarget(null); setSteerText(''); refreshJobs(); },
        onError: (error) => toast.error(error.message),
    }));
    const replay = useMutation(orpc.agentJobs.replay.mutationOptions({
        onSuccess: ({ job, created }) => {
            toast.success(created ? 'Replay queued' : 'The same replay is already queued');
            setOpen(false);
            void navigate({ to: '/jobs/$jobId', params: { jobId: job.id } });
        },
        onError: (error) => toast.error(error.message),
    }));
    const createDocument = useMutation(orpc.documents.put.mutationOptions({
        onSuccess: ({ document }) => {
            toast.success(`Created ${document.kind} ${document.key}`);
            setOpen(false);
            void invalidateRouters(queryClient, 'documents');
            void navigate({ to: '/playbooks' });
        },
        onError: (error) => toast.error(error.message),
    }));

    useEffect(() => {
        const id = window.setTimeout(() => setDebounced(term.trim()), 250);
        return () => window.clearTimeout(id);
    }, [term]);
    useEffect(() => {
        if (open) {
            setRecent(readRecentSearches());
            return;
        }
        setTerm('');
        setDebounced('');
        setSelectedJob(null);
        setHandoffTarget(null);
    }, [open]);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'p') return;
            event.preventDefault();
            setOpen((value) => !value);
        };
        const onOpen = () => setOpen(true);
        window.addEventListener('keydown', onKey);
        window.addEventListener(COMMAND_OPEN_EVENT, onOpen);
        return () => {
            window.removeEventListener('keydown', onKey);
            window.removeEventListener(COMMAND_OPEN_EVENT, onOpen);
        };
    }, []);

    const go = (to: string, search?: Record<string, string>) => {
        setOpen(false);
        void navigate({ to, ...(search ? { search } : {}) } as never);
    };

    const inbox = useMemo(
        () =>
            sortQueue(
                buildQueue({
                    repositories: repositories.data?.requests,
                    capabilities: capabilities.data?.requests,
                    people: people.data?.requests,
                    environments: environments.data?.requests,
                    grants: capabilities.data?.grants,
                    catalog: capabilities.data?.catalog,
                }),
            ).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 6),
        [repositories.data, capabilities.data, people.data, environments.data],
    );

    const documentHits = useMemo(() => {
        const needle = debounced.toLowerCase();
        if (needle.length < 2 || !documents.data) return [];
        return documents.data.documents
            .filter((document) => `${document.kind} ${document.scope} ${document.key} ${JSON.stringify(document.data)}`.toLowerCase().includes(needle))
            .slice(0, 8);
    }, [documents.data, debounced]);

    const projectHits = useMemo<EntityHit[]>(
        () =>
            (scopes.data?.scopes ?? []).map((scope) => ({
                id: `project:${scope.platform}:${scope.id}`,
                label: scope.label,
                group: 'Projects',
                hint: `${scope.platformName} · ${scope.id}`,
                keywords: [scope.id, scope.platform, scope.platformName, 'project', 'repository', 'repo'],
                to: '/repositories',
            })),
        [scopes.data],
    );

    const studioHits = useMemo<EntityHit[]>(
        () =>
            (documents.data?.documents ?? [])
                .filter((document) => document.kind === 'harness' || document.kind === 'workflow')
                .map((document) => ({
                    id: `studio:${document.id}`,
                    label: document.key,
                    group: 'Harnesses, workflows and playbooks',
                    hint: `${KIND_LABEL[document.kind as 'harness' | 'workflow'] ?? document.kind} · ${document.scope} · v${document.version}`,
                    keywords: [document.kind, document.scope, document.key, 'harness', 'workflow', 'playbook'],
                    updatedAt: document.updatedAt,
                    to: '/playbooks',
                })),
        [documents.data],
    );

    const playbookHits = useMemo<EntityHit[]>(
        () =>
            (playbooks.data?.playbooks ?? []).map((playbook) => ({
                id: `playbook:${playbook.id}`,
                label: playbook.name,
                group: 'Harnesses, workflows and playbooks',
                hint: `${playbook.mode} · ${playbook.scope}${playbook.enabled ? '' : ' · off'}`,
                keywords: [playbook.slug, playbook.category, playbook.mode, 'playbook'],
                updatedAt: playbook.updatedAt,
                to: '/playbooks',
            })),
        [playbooks.data],
    );

    const ticketHits = useMemo<EntityHit[]>(() => {
        const seen = new Set<string>();
        const hits: EntityHit[] = [];
        for (const job of jobs.data?.jobs ?? []) {
            const key = `${job.repositoryFullName}#${job.sourceRef}`;
            if (seen.has(key)) continue;
            seen.add(key);
            hits.push({
                id: `ticket:${key}`,
                label: job.issueTitle ?? job.sourceRef,
                group: 'Tickets and work items',
                hint: `${job.repositoryFullName} · ${job.sourceRef}`,
                keywords: [job.sourceRef, job.repositoryFullName, job.sourceScope, 'ticket', 'issue', 'work item'],
                updatedAt: job.createdAt,
                to: `/jobs/${job.id}`,
            });
        }
        return hits;
    }, [jobs.data]);

    const accessHits = useMemo<EntityHit[]>(() => {
        const members = (users.data?.users ?? []).map((user) => ({
            id: `member:${user.id}`,
            label: user.name ?? user.login,
            group: 'People and access',
            hint: `${user.role} · ${user.platform}${user.disabled ? ' · disabled' : ''}`,
            keywords: [user.login, user.name ?? '', user.platform, 'person', 'user', 'member'],
            to: '/access',
        }));
        const waiting = (people.data?.requests ?? []).map((request) => ({
            id: `access:${request.id}`,
            label: request.name ?? request.login,
            group: 'People and access',
            hint: `Waiting to sign in · ${request.platform}`,
            keywords: [request.login, request.name ?? '', request.platform, 'access', 'request', 'sign in'],
            updatedAt: request.lastRequestedAt,
            to: '/access',
        }));
        return [...waiting, ...members];
    }, [users.data, people.data]);

    const entityGroups = useMemo(
        () => [
            { heading: 'Projects', icon: <FolderGit2Icon />, hits: rankPalette(projectHits, debounced, 6) },
            { heading: 'Harnesses, workflows and playbooks', icon: <WorkflowIcon />, hits: rankPalette([...studioHits, ...playbookHits], debounced, 6) },
            { heading: 'Tickets and work items', icon: <TicketIcon />, hits: rankPalette(ticketHits, debounced, 6) },
            { heading: 'People and access', icon: <UsersIcon />, hits: rankPalette(accessHits, debounced, 6) },
        ],
        [projectHits, studioHits, playbookHits, ticketHits, accessHits, debounced],
    );

    const labEntries = useMemo<LabEntry[]>(
        () => [
            { id: 'labs-hub', label: 'Labs: every operational console', to: '/labs', installed: true },
            ...LAB_CONSOLES.filter((console) => !PALETTE_PATHS.has(console.path)).map((console) => ({ id: console.id, label: console.title, to: console.path, installed: isInstalled(console.path, router.routesByPath) })),
        ],
        [router.routesByPath],
    );

    const createStarter = (kind: 'harness' | 'workflow') => {
        const taken = (documents.data?.documents ?? []).map((document) => document.key);
        const key = keyFromName(kind === 'harness' ? 'New harness' : 'New workflow', taken);
        const data = kind === 'harness' ? { ...HARNESS_STARTER, id: key } : { ...WORKFLOW_STARTER, id: key };
        createDocument.mutate({ kind, scope: 'global', key, data });
    };

    const currentPriority = selectedJob?.priority ?? 0;
    const selectedFinished = selectedJob ? TERMINAL_STATES.includes(selectedJob.state) : false;

    return (
        <>
            <CommandDialog
                open={open}
                onOpenChange={setOpen}
                title="Quick open"
                description="Jump to a job, a project, a harness, a ticket, a person or a page; act on a recent job."
                className="w-full max-w-full sm:max-w-2xl"
            >
                <CommandInput autoFocus value={term} onValueChange={setTerm} placeholder="Search jobs, projects, playbooks, tickets and people…" />
                <CommandList className="max-h-[min(65dvh,32rem)]">
                    <CommandEmpty>Nothing matches.</CommandEmpty>
                    <CommandGroup heading="Actions">
                        <CommandItem onSelect={() => { setOpen(false); openAssistant(); }}>
                            <SparklesIcon />Ask the assistant
                            <CommandShortcut>Ctrl K</CommandShortcut>
                        </CommandItem>
                        <CommandItem
                            value={`search everything ${term}`}
                            onSelect={() => {
                                const wanted = term.trim();
                                if (wanted.length >= 2) setRecent(rememberSearch(wanted));
                                go('/search', wanted.length >= 2 ? { q: wanted } : undefined);
                            }}
                        >
                            <SearchIcon />Search everything{term.trim().length >= 2 ? ` for “${term.trim()}”` : ''}
                        </CommandItem>
                        <CommandItem onSelect={() => go('/chat')}>
                            <MessageSquarePlusIcon />New conversation
                            <CommandShortcut>Ctrl ⇧ O</CommandShortcut>
                        </CommandItem>
                        <CommandItem value="digest daily" onSelect={() => { setOpen(false); setDigestPeriod('day'); setDigestOpen(true); }}>
                            <CalendarClockIcon />Open the daily digest
                        </CommandItem>
                        <CommandItem value="digest weekly" onSelect={() => { setOpen(false); setDigestPeriod('week'); setDigestOpen(true); }}>
                            <CalendarClockIcon />Open the weekly digest
                        </CommandItem>
                        <CommandItem value="new harness document" disabled={!canWrite || createDocument.isPending} onSelect={() => createStarter('harness')}>
                            <FileTextIcon />New harness (document)
                        </CommandItem>
                        <CommandItem value="new workflow document" disabled={!canWrite || createDocument.isPending} onSelect={() => createStarter('workflow')}>
                            <FileTextIcon />New workflow (document)
                        </CommandItem>
                    </CommandGroup>

                    {recent.length ? (
                        <>
                            <CommandSeparator />
                            <CommandGroup heading="Recent searches">
                                {recent.map((entry) => (
                                    <CommandItem key={entry} value={`recent search ${entry}`} onSelect={() => go('/search', { q: entry })}>
                                        <HistoryIcon />
                                        <span className="min-w-0 flex-1 truncate">{entry}</span>
                                    </CommandItem>
                                ))}
                            </CommandGroup>
                        </>
                    ) : null}

                    {selectedJob ? (
                        <>
                            <CommandSeparator />
                            <CommandGroup heading={`Job: ${selectedJob.issueTitle ?? selectedJob.sourceRef}`}>
                                <CommandItem value={`job-open ${selectedJob.id}`} onSelect={() => go(`/jobs/${encodeURIComponent(selectedJob.id)}`)}>
                                    <BriefcaseIcon />Open {selectedJob.sourceRef}
                                </CommandItem>
                                {!selectedFinished && !selectedJob.paused ? (
                                    <CommandItem value={`job-pause ${selectedJob.id}`} disabled={!canWrite || pause.isPending} onSelect={() => pause.mutate({ jobId: selectedJob.id })}>
                                        <PauseIcon />Pause after the current step
                                    </CommandItem>
                                ) : null}
                                {!selectedFinished && selectedJob.paused ? (
                                    <CommandItem value={`job-resume ${selectedJob.id}`} disabled={!canWrite || resume.isPending} onSelect={() => resume.mutate({ jobId: selectedJob.id })}>
                                        <PlayIcon />Resume this job
                                    </CommandItem>
                                ) : null}
                                {!selectedFinished ? (
                                    <CommandItem
                                        value={`job-steer ${selectedJob.id}`}
                                        disabled={!canWrite}
                                        onSelect={() => { setOpen(false); setSteerText(''); setSteerTarget(selectedJob); }}
                                    >
                                        <MessageSquareTextIcon />Steer the agent…
                                    </CommandItem>
                                ) : (
                                    <CommandItem value={`job-replay ${selectedJob.id}`} disabled={!canWrite || replay.isPending} onSelect={() => replay.mutate({ jobId: selectedJob.id })}>
                                        <HistoryIcon />Replay from the same task
                                    </CommandItem>
                                )}
                                {PRIORITIES.map((entry) => (
                                    <CommandItem
                                        key={entry.value}
                                        value={`job-priority ${entry.value} ${selectedJob.id}`}
                                        disabled={!canWrite || priority.isPending || currentPriority === entry.value}
                                        onSelect={() => priority.mutate({ jobId: selectedJob.id, priority: entry.value })}
                                    >
                                        <ListOrderedIcon />Priority: {entry.label}{currentPriority === entry.value ? ' (current)' : ''}
                                    </CommandItem>
                                ))}
                            </CommandGroup>
                        </>
                    ) : null}

                    {currentJob.data?.job ? (
                        <>
                            <CommandSeparator />
                            <CommandGroup heading={`This job: ${currentJob.data.job.sourceRef}`}>
                                {canExplainFailure(currentJob.data.job) ? (
                                    <CommandItem
                                        value={`job-explain-failure ${currentJob.data.job.id}`}
                                        onSelect={() => {
                                            const job = currentJob.data?.job;
                                            if (!job) return;
                                            setOpen(false);
                                            openAssistant({ prompt: failureExplanationPrompt(job, { jobUrl: `${window.location.origin}/jobs/${job.id}` }) });
                                        }}
                                    >
                                        <SparklesIcon />Explain job failure
                                        <CommandShortcut>E</CommandShortcut>
                                    </CommandItem>
                                ) : null}
                                {canHandOff(currentJob.data.job) ? (
                                    <CommandItem value={`job-handoff ${currentJob.data.job.id}`} disabled={!canWrite} onSelect={() => { setOpen(false); setHandoffTarget(currentJob.data?.job ?? null); }}>
                                        <WrenchIcon />Hand off to a fixer
                                        <CommandShortcut>H</CommandShortcut>
                                    </CommandItem>
                                ) : null}
                            </CommandGroup>
                        </>
                    ) : null}

                    <CommandSeparator />
                    <CommandGroup heading="Pages">
                        {PALETTE_PAGES.map((entry) => (
                            <CommandItem key={entry.id} value={`page ${entry.label} ${entry.keywords.join(' ')} ${entry.to}`} onSelect={() => go(entry.to)}>
                                <ArrowUpRightIcon />{entry.label}
                            </CommandItem>
                        ))}
                    </CommandGroup>

                    {entityGroups.map((group) => (
                        group.hits.length ? (
                            <Fragment key={group.heading}>
                                <CommandSeparator />
                                <CommandGroup heading={group.heading}>
                                    {group.hits.map((hit) => (
                                        <CommandItem
                                            key={hit.id}
                                            value={`${hit.group} ${hit.label} ${hit.hint ?? ''} ${(hit.keywords ?? []).join(' ')}`}
                                            onSelect={() => go(hit.to)}
                                        >
                                            {group.icon}
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate">{hit.label}</span>
                                                {hit.hint ? <span className="block truncate text-xs text-muted-foreground">{hit.hint}</span> : null}
                                            </span>
                                            <ArrowUpRightIcon className="shrink-0 text-muted-foreground" />
                                        </CommandItem>
                                    ))}
                                </CommandGroup>
                            </Fragment>
                        ) : null
                    ))}
                    <CommandSeparator />
                    <CommandGroup heading="Labs">
                        {labEntries.map((entry) => (
                            <CommandItem
                                key={entry.id}
                                value={`labs ${entry.label} ${entry.to}`}
                                disabled={!entry.installed}
                                onSelect={() => go(entry.to)}
                            >
                                {entry.id === 'labs-hub' ? <FlaskConicalIcon /> : <ArrowUpRightIcon />}
                                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                                {entry.installed ? null : <span className="shrink-0 text-xs text-muted-foreground">Not installed</span>}
                            </CommandItem>
                        ))}
                    </CommandGroup>
                    <CommandSeparator />
                    <CommandGroup heading="Appearance">
                        <CommandItem onSelect={() => { setChoice(choice === 'dark' ? 'light' : 'dark'); setOpen(false); }}>
                            {choice === 'dark' ? <SunIcon /> : <MoonIcon />}Switch to the {choice === 'dark' ? 'light' : 'dark'} theme
                        </CommandItem>
                        {choice !== 'system' ? (
                            <CommandItem onSelect={() => { setChoice('system'); setOpen(false); }}>
                                <MonitorIcon />Follow the system theme
                            </CommandItem>
                        ) : null}
                    </CommandGroup>

                    {debounced.length >= 2 ? (
                        <>
                            <CommandSeparator />
                            <CommandGroup heading="Documents">
                                {documentHits.length ? (
                                    documentHits.map((document) => (
                                        <CommandItem
                                            key={document.id}
                                            value={`${document.id} document ${document.kind} ${document.scope} ${document.key}`}
                                            onSelect={() => go('/playbooks')}
                                        >
                                            <FileTextIcon />
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate">{document.key}</span>
                                                <span className="block truncate text-xs text-muted-foreground">{document.kind} · {document.scope} · v{document.version}</span>
                                            </span>
                                        </CommandItem>
                                    ))
                                ) : (
                                    <CommandItem disabled value="no-document-hits">{documents.isLoading ? 'Searching documents…' : documents.isError ? 'Documents unavailable' : 'No document matches'}</CommandItem>
                                )}
                            </CommandGroup>
                        </>
                    ) : null}

                    <CommandSeparator />
                    <CommandGroup heading="Recent approvals and inbox">
                        {inbox.length ? (
                            inbox.map((item) => (
                                <CommandItem key={item.key} value={`inbox ${item.key} ${item.title} ${item.project ?? ''}`} onSelect={() => go(item.auditHref)}>
                                    <InboxIcon />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate">{item.title}</span>
                                        <span className="block truncate text-xs text-muted-foreground">{QUEUE_TYPE_LABEL[item.type]} · {item.project ?? 'Organisation'} · {relativeTime(item.createdAt)}</span>
                                    </span>
                                    <span className="shrink-0 text-xs text-muted-foreground">{item.pending ? 'Pending' : item.status}</span>
                                </CommandItem>
                            ))
                        ) : (
                            <CommandItem disabled value="no-inbox-items">{isMember ? 'Nothing in the inbox' : 'Sign in to see the inbox'}</CommandItem>
                        )}
                    </CommandGroup>

                    <CommandSeparator />
                    <CommandGroup heading="Recent jobs">
                        {jobs.data?.jobs.length ? (
                            jobs.data.jobs.map((job) => {
                                const meta = stateMeta(job);
                                return (
                                    <CommandItem key={job.id} value={`${job.id} job ${job.issueTitle ?? job.sourceRef} ${job.repositoryFullName} ${job.sourceRef}`} onSelect={() => { setSelectedJob(job); setTerm(''); setDebounced(''); }}>
                                        <BriefcaseIcon />
                                        <span className="min-w-0 flex-1 truncate">{job.issueTitle ?? job.sourceRef}</span>
                                        <span className="shrink-0 text-xs text-muted-foreground">{meta.label} · {job.repositoryFullName}</span>
                                    </CommandItem>
                                );
                            })
                        ) : (
                            <CommandItem disabled value="no-recent-jobs">{jobs.isLoading ? 'Loading jobs…' : 'No job yet'}</CommandItem>
                        )}
                    </CommandGroup>
                    <CommandSeparator />
                    {debounced.length >= 2 ? (
                        <>
                            <CommandGroup heading="In conversations">
                                {messages.data?.hits.length ? (
                                    messages.data.hits.map((hit) => (
                                        <CommandItem key={hit.messageId} value={`${hit.messageId} ${hit.role} ${hit.conversationTitle} ${hit.snippet}`} onSelect={() => go('/chat', { c: hit.conversationId, m: hit.messageId })}>
                                            <MessageSquareIcon />
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate text-xs text-muted-foreground">{hit.conversationTitle}</span>
                                                <span className="block truncate">{hit.snippet}</span>
                                            </span>
                                        </CommandItem>
                                    ))
                                ) : (
                                    <CommandItem disabled value="no-message-hits">{messages.isLoading ? 'Searching…' : messages.isError ? 'Search unavailable' : 'No message matches'}</CommandItem>
                                )}
                            </CommandGroup>
                        </>
                    ) : null}
                    <CommandGroup heading="Conversations">
                        {conversations.data?.conversations.length ? (
                            conversations.data.conversations.slice(0, 12).map((conversation) => (
                                <CommandItem key={conversation.id} value={`${conversation.id} chat ${conversation.title} ${conversation.scope ?? ''}`} onSelect={() => go('/chat', { c: conversation.id })}>
                                    <MessageSquareIcon />
                                    <span className="min-w-0 flex-1 truncate">{conversation.title || 'New conversation'}</span>
                                    <span className="shrink-0 text-xs text-muted-foreground">{relativeTime(conversation.updatedAt)}</span>
                                    {conversation.busy ? <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-info motion-reduce:animate-none" aria-label="Working" /> : null}
                                </CommandItem>
                            ))
                        ) : (
                            <CommandItem disabled value="no-conversations">{conversations.isLoading ? 'Loading conversations…' : 'No conversation yet'}</CommandItem>
                        )}
                    </CommandGroup>
                </CommandList>
            </CommandDialog>

            <Dialog open={steerTarget !== null} onOpenChange={(value) => { if (!value) setSteerTarget(null); }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>Steer the agent</DialogTitle>
                        <DialogDescription>
                            A short note the agent hears on its next coordination read. It is delivered to {steerTarget?.issueTitle ?? steerTarget?.sourceRef ?? 'this job'} only.
                        </DialogDescription>
                    </DialogHeader>
                    <Textarea
                        autoFocus
                        value={steerText}
                        onChange={(event) => setSteerText(event.target.value)}
                        placeholder="Use the payments service for retries; stop after one failing test."
                        maxLength={1000}
                        rows={4}
                        aria-label="Note for the agent"
                    />
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setSteerTarget(null)}>Cancel</Button>
                        <Button
                            disabled={!steerText.trim() || steer.isPending || !steerTarget}
                            onClick={() => { if (steerTarget) steer.mutate({ jobId: steerTarget.id, text: steerText.trim() }); }}
                        >
                            {steer.isPending ? 'Sending…' : 'Send the note'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {handoffTarget ? <HandoffDialog job={handoffTarget} open onOpenChange={(value) => { if (!value) setHandoffTarget(null); }} /> : null}
            <DigestDialog open={digestOpen} onOpenChange={setDigestOpen} initialPeriod={digestPeriod} />
        </>
    );
}
