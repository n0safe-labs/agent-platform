import type { FollowUp } from '../policy/policy';

/**
 * What the bot says on the issue/PR it was asked to work on. Pure so the wording is unit tested.
 * One comment per job, edited in place (the platform's job marker), so a thread never fills up with status noise.
 */

export interface StatusInput {
    state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
    role: string;
    botName: string;
    jobId: string;
    level: FollowUp;
    dashboardUrl?: string | null;
    provider?: string | null;
    model?: string | null;
    summary?: string | null;
    pullRequestUrl?: string | null;
    note?: string | null;
    failure?: string | null;
}

const ROLE_VERB: Record<string, string> = {
    issue_solver: 'working on a fix',
    code_reviewer: 'reviewing this pull request',
    issue_triage: 'triaging this issue',
};

const quote = (text: string) => text.trim().replace(/\n/g, '\n> ');

export function renderStatus(input: StatusInput): string | null {
    if (input.level === 'off') return null;
    const verb = ROLE_VERB[input.role] ?? 'working on this';
    const lines: string[] = [];
    switch (input.state) {
        case 'queued':
            lines.push(`👀 **${input.botName}** picked this up and will start ${verb} shortly.`);
            break;
        case 'running':
            lines.push(`⚙️ **${input.botName}** is ${verb}…`);
            if (input.level === 'detailed' && input.provider) lines.push(`Using ${input.provider}${input.model ? ` · ${input.model}` : ''}.`);
            break;
        case 'succeeded':
            lines.push(input.pullRequestUrl ? `✅ **${input.botName}** finished and opened a draft pull request: ${input.pullRequestUrl}` : `✅ **${input.botName}** finished.`);
            if (input.note) lines.push(input.note);
            if (input.summary) lines.push(`**Summary**\n\n${input.summary.slice(0, input.level === 'detailed' ? 6000 : 1200)}`);
            break;
        case 'failed':
            lines.push(`❌ **${input.botName}** could not finish this.`);
            if (input.failure) lines.push(`> ${quote(input.failure.slice(0, input.level === 'detailed' ? 1500 : 300))}`);
            break;
        case 'cancelled':
            lines.push(`⏹ The job was cancelled.`);
            break;
    }
    const footer = [`Job \`${input.jobId.slice(0, 8)}\``, 'never merged automatically', input.dashboardUrl ? `[details](${input.dashboardUrl})` : null].filter(Boolean).join(' · ');
    lines.push(`_${footer}_`);
    return lines.join('\n\n');
}

export function renderRefusal(input: { botName: string; reason: string }): string {
    return `🚫 **${input.botName}** can't take this: ${input.reason}.\n\n_Policies decide what the bot may work on. An administrator can change them in the dashboard._`;
}

export interface ChildLine {
    ref: string;
    title: string | null;
    state: string;
    pullRequestUrl?: string | null;
    jobUrl?: string | null;
}

const STATE_ICON: Record<string, string> = {
    QUEUED: '👀',
    SUCCEEDED: '✅',
    FAILED: '❌',
    CANCELLED: '⏹',
    TIMED_OUT: '⏱',
    WAITING_FOR_INPUT: '❓',
};

const STATE_WORD: Record<string, string> = {
    QUEUED: 'queued',
    SUCCEEDED: 'done',
    FAILED: 'failed',
    CANCELLED: 'cancelled',
    TIMED_OUT: 'timed out',
    WAITING_FOR_INPUT: 'waiting for an answer',
};

/** The one comment on a parent's thread that follows its sub-tasks: a line each, edited in place as they progress. */
export function renderChildren(input: { botName: string; children: ChildLine[] }): string {
    const done = input.children.filter((child) => child.state === 'SUCCEEDED').length;
    const lines = input.children.map((child) => {
        const icon = STATE_ICON[child.state] ?? '⚙️';
        const word = STATE_WORD[child.state] ?? 'working';
        const title = child.title ? ` ${child.title.replace(/\s+/g, ' ').slice(0, 100)}` : '';
        const links = [child.pullRequestUrl ? `[change](${child.pullRequestUrl})` : '', child.jobUrl ? `[session](${child.jobUrl})` : ''].filter(Boolean).join(' · ');
        return `- ${icon} \`${child.ref}\`${title} — ${word}${links ? ` (${links})` : ''}`;
    });
    return [`**${input.botName} split this into ${input.children.length} sub-task${input.children.length === 1 ? '' : 's'}** (${done} done):`, '', ...lines].join('\n');
}
