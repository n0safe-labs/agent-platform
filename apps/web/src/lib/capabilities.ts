/** Plain-language text for what an agent asked for (capability requests and grants). Pure: no React, no network. */

export type CapabilityKind = 'web_host' | 'budget' | 'secret' | 'tool' | 'approval' | 'resources' | 'action';
export type CapabilityDuration = 'job' | 'week' | 'project';

/** The loose payload the API carries for every kind. */
export interface CapabilityPayload {
    hosts?: string[] | undefined;
    steps?: number | undefined;
    minutes?: number | undefined;
    name?: string | undefined;
    server?: string | undefined;
    action?: string | undefined;
    risk?: string | undefined;
    memoryMb?: number | undefined;
    cpus?: number | undefined;
    tool?: string | undefined;
    target?: string | undefined;
}

export const KIND_LABEL: Record<CapabilityKind, string> = {
    web_host: 'Web access',
    budget: 'More budget',
    secret: 'Credential',
    tool: 'MCP server',
    approval: 'Approval',
    resources: 'Bigger worker',
    action: 'Sensitive action',
};

export const DURATION_LABEL: Record<CapabilityDuration, string> = {
    job: 'Only this job',
    week: 'For a week',
    project: 'For the whole project',
};

export function durationLabel(duration: CapabilityDuration | null | undefined): string {
    return duration ? DURATION_LABEL[duration] : '—';
}

/** Kinds where a longer lifetime makes no sense: a one-off approval, extra steps or a bigger worker for one run. */
const JOB_ONLY: readonly CapabilityKind[] = ['approval', 'budget', 'resources'];

export function allowedDurations(kind: CapabilityKind): CapabilityDuration[] {
    return JOB_ONLY.includes(kind) ? ['job'] : ['job', 'week', 'project'];
}

function plural(count: number, one: string, many = `${one}s`): string {
    return `${count} ${count === 1 ? one : many}`;
}

/** What the request is about, without the verb ("pypi.org, files.pythonhosted.org"). */
export function subject(kind: CapabilityKind, payload: CapabilityPayload): string {
    switch (kind) {
        case 'web_host':
            return payload.hosts?.length ? payload.hosts.join(', ') : 'unspecified hosts';
        case 'budget': {
            const parts: string[] = [];
            if (payload.steps) parts.push(`${plural(payload.steps, 'more step')}`);
            if (payload.minutes) parts.push(`${plural(payload.minutes, 'more minute')}`);
            return parts.length ? parts.join(' and ') : 'a larger budget';
        }
        case 'secret':
            return payload.name ?? 'an unnamed credential';
        case 'tool':
            return payload.server ?? 'an unnamed server';
        case 'approval':
            return payload.action ?? 'an unnamed action';
        case 'action':
            return `${payload.tool ?? 'an unnamed tool'}${payload.target ? ` on ${payload.target}` : ''}`;
        case 'resources': {
            const parts: string[] = [];
            if (payload.memoryMb) parts.push(`${payload.memoryMb} MB`);
            if (payload.cpus) parts.push(`${plural(payload.cpus, 'CPU')}`);
            return parts.length ? parts.join(', ') : 'a bigger worker';
        }
    }
}

/** The agent's ask as a sentence: "Wants to read pypi.org". */
export function headline(kind: CapabilityKind, payload: CapabilityPayload): string {
    const what = subject(kind, payload);
    switch (kind) {
        case 'web_host':
            return `Wants to read ${what}`;
        case 'budget':
            return `Wants ${what}`;
        case 'secret':
            return `Wants the credential ${what}`;
        case 'tool':
            return `Wants to use the MCP server ${what}`;
        case 'approval':
            return `Asks permission to ${what}`;
        case 'action':
            return `Asks to use ${what}`;
        case 'resources':
            return `Wants a bigger worker: ${what}`;
    }
}

/** Where a grant applies. */
export function grantScopeLabel(jobId: string | null): string {
    return jobId ? `Job ${jobId}` : 'Whole project';
}

/** Who decided: `rule` means an operator rule approved it automatically. */
export function deciderLabel(decidedBy: string | null | undefined): string {
    if (!decidedBy) return '—';
    return decidedBy === 'rule' ? 'automatic rule' : decidedBy;
}
