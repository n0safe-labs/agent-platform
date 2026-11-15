/** Presentation helpers: the dashboard never shows raw enum strings or ISO timestamps. */

export type Tone = 'ok' | 'err' | 'warn' | 'info' | 'accent' | 'plain';

export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
    if (!iso) return '—';
    const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
    if (Number.isNaN(seconds)) return '—';
    if (seconds < 5) return 'just now';
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.round(hours / 24);
    return days < 30 ? `${days}d ago` : new Date(iso).toLocaleDateString();
}

export function duration(ms: number | null | undefined): string {
    if (ms === null || ms === undefined) return '—';
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export const STATE_META: Record<string, { label: string; tone: Tone; live?: boolean }> = {
    QUEUED: { label: 'Queued', tone: 'plain' },
    SCHEDULING: { label: 'Scheduling', tone: 'info', live: true },
    PROVISIONING: { label: 'Starting worker', tone: 'info', live: true },
    STARTING: { label: 'Starting agent', tone: 'info', live: true },
    RUNNING: { label: 'Running', tone: 'info', live: true },
    WAITING_FOR_INPUT: { label: 'Waiting for input', tone: 'warn' },
    VALIDATING: { label: 'Validating', tone: 'info', live: true },
    PUBLISHING: { label: 'Publishing', tone: 'info', live: true },
    SUCCEEDED: { label: 'Succeeded', tone: 'ok' },
    FAILED: { label: 'Failed', tone: 'err' },
    CANCELLED: { label: 'Cancelled', tone: 'plain' },
    TIMED_OUT: { label: 'Timed out', tone: 'err' },
    CLEANING_UP: { label: 'Cleaning up', tone: 'plain' },
};

/** The label of a job's state: a job that waits says what for (an answer, or an administrator's approval). */
export function stateMeta(job: { state: string; waitingFor?: string | null }): { label: string; tone: Tone; live?: boolean } {
    if (job.state === 'WAITING_FOR_INPUT' && job.waitingFor === 'access') return { label: 'Waiting for approval', tone: 'warn' };
    if (job.state === 'WAITING_FOR_INPUT' && job.waitingFor === 'answer') return { label: 'Waiting for answer', tone: 'warn' };
    return STATE_META[job.state] ?? { label: job.state, tone: 'plain' };
}

export const ROLE_LABEL: Record<string, string> = {
    issue_solver: 'Solves issues',
    code_reviewer: 'Reviews pull requests',
    issue_triage: 'Triages',
    qa_tester: 'Tests environments',
    investigator: 'Investigates',
};

export const TRIGGER_LABEL: Record<string, string> = {
    issue_label: 'Label',
    assigned: 'Assigned',
    issue_opened: 'Issue opened',
    issue_comment: 'Command',
    manual: 'Manual',
    retry: 'Retry',
    mention: 'Mention',
    pull_request: 'Pull request',
    sub_agent: 'Sub-agent',
    ci_fix: 'Failing checks',
};

export const FAILURE_LABEL: Record<string, string> = {
    artifact_rejected: 'Result rejected by validation',
    publication_failure: 'Could not publish the result',
    agent_failure: 'The agent could not run',
    agent_host_unreachable: 'The agent host was unreachable',
    controller_restart: 'Interrupted by a restart',
    timeout: 'Timed out',
    cancelled: 'Cancelled',
    infrastructure_failure: 'Infrastructure problem',
    provisioning_failure: 'Could not start a worker',
};

export const TERMINAL_STATES = ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'];

export type EventKind = { icon: string; tone: Tone; title: string };
const EVENT_KINDS: Array<[RegExp, EventKind]> = [
    [/^job\.queued$/, { icon: '＋', tone: 'plain', title: 'Queued' }],
    [/^job\.provisioning$/, { icon: '⚙', tone: 'info', title: 'Starting a worker' }],
    [/^job\.starting$/, { icon: '⚙', tone: 'info', title: 'Worker started' }],
    [/^workspace\.seeded$/, { icon: '⇩', tone: 'info', title: 'Checked out the code' }],
    [/^agent\.session\.connected$/, { icon: '⇄', tone: 'info', title: 'Connected to the agent' }],
    [/^agent\.session\.providers$/, { icon: '☰', tone: 'plain', title: 'Providers available' }],
    [/^agent\.session\.authenticated$/, { icon: '✓', tone: 'ok', title: 'Provider authenticated' }],
    [/^agent\.session\.created$/, { icon: '◌', tone: 'plain', title: 'Session created' }],
    [/^agent\.session\.ready$/, { icon: '✓', tone: 'ok', title: 'Agent ready' }],
    [/^job\.running$/, { icon: '▶', tone: 'info', title: 'Running' }],
    [/^agent\.turn\.started$/, { icon: '▶', tone: 'info', title: 'Agent started working' }],
    [/^agent\.turn\.delta$/, { icon: '…', tone: 'plain', title: 'Agent output' }],
    [/^agent\.turn\.completed$/, { icon: '✓', tone: 'ok', title: 'Agent finished' }],
    [/^agent\.reasoning$/, { icon: '◌', tone: 'plain', title: 'Reflection' }],
    [/^agent\.reflection\.mode$/, { icon: '◌', tone: 'plain', title: 'Reflection level' }],
    [/^agent\.questions$/, { icon: '?', tone: 'warn', title: 'The agent asked for information' }],
    [/^job\.input_provided$/, { icon: '↩', tone: 'info', title: 'Answer provided' }],
    [/^agent\.tool\./, { icon: '⌘', tone: 'plain', title: 'Tool call' }],
    [/^agent\.approval_denied$/, { icon: '⛔', tone: 'warn', title: 'Tool call denied' }],
    [/^job\.validating$/, { icon: '⌕', tone: 'info', title: 'Validating the result' }],
    [/^job\.publishing$/, { icon: '⇧', tone: 'info', title: 'Publishing' }],
    [/^job\.succeeded$/, { icon: '✓', tone: 'ok', title: 'Succeeded' }],
    [/^job\.failed$/, { icon: '✕', tone: 'err', title: 'Failed' }],
    [/^job\.cancelled$/, { icon: '■', tone: 'plain', title: 'Cancelled' }],
    [/^job\.cleaned$/, { icon: '⌫', tone: 'plain', title: 'Worker removed' }],
    [/^job\.cleanup_failed$/, { icon: '!', tone: 'warn', title: 'Cleanup problem' }],
    [/^job\.sub_agent_spawned$/, { icon: '⑂', tone: 'accent', title: 'Started a sub-agent' }],
    [/^job\.sub_agent_update$/, { icon: '⑂', tone: 'info', title: 'Sub-agent update' }],
    [/^agent\.message_received$/, { icon: '✉', tone: 'info', title: 'Message from another agent' }],
    [/^agent\.parent_message_sent$/, { icon: '✉', tone: 'info', title: 'Told the parent job' }],
    [/^agent\.parent_message_refused$/, { icon: '⛔', tone: 'warn', title: 'Parent message refused' }],
    [/^job\.message_received$/, { icon: '✉', tone: 'info', title: 'Message for this job' }],
    [/^agent\.issue_created$/, { icon: '＋', tone: 'accent', title: 'Opened an issue' }],
    [/^agent\.spawn_refused$/, { icon: '⛔', tone: 'warn', title: 'Follow-up refused' }],
    [/^agent\.spawn_ignored$/, { icon: '!', tone: 'warn', title: 'Follow-up request ignored' }],
    [/^job\.retried$/, { icon: '↻', tone: 'plain', title: 'Retried' }],
];

export function eventKind(type: string, level: string): EventKind {
    const found = EVENT_KINDS.find(([pattern]) => pattern.test(type));
    if (found) return level === 'error' && found[1].tone !== 'err' ? { ...found[1], tone: 'err' } : found[1];
    return { icon: '•', tone: level === 'error' ? 'err' : level === 'warn' ? 'warn' : 'plain', title: type };
}

/** Human labels for worker size presets (a select, never typed CPU/memory numbers). */
export const WORKER_SIZES = [
    { id: 'small', label: 'Small · 1 CPU, 2 GB', cpus: '1', memoryMb: 2048 },
    { id: 'medium', label: 'Medium · 2 CPUs, 4 GB', cpus: '2', memoryMb: 4096 },
    { id: 'large', label: 'Large · 4 CPUs, 8 GB', cpus: '4', memoryMb: 8192 },
] as const;

export const TIMEOUTS = [
    { seconds: 300, label: '5 minutes' },
    { seconds: 900, label: '15 minutes' },
    { seconds: 1800, label: '30 minutes' },
    { seconds: 3600, label: '1 hour' },
    { seconds: 7200, label: '2 hours' },
] as const;

