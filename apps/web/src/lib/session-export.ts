import { duration } from './format';
import type { Session, TranscriptItem } from './session';
import { stripSpawnBlocks } from './session';
import { describeTool } from './tool-view';

/**
 * The session as Markdown, to paste into a ticket or a review, or to keep. Pure: no page, no clock. What it keeps is
 * what a reader needs (the agent's words, what it did, what it asked, what it showed, what changed); reasoning is left
 * out unless asked for, and tool output is never included (it can be long and may hold things nobody meant to share).
 */
export interface ExportJob {
    sourceRef: string;
    issueTitle: string | null;
    state: string;
    repositoryFullName: string;
    agentProvider?: string | null;
    agentModel?: string | null;
    pullRequestUrl?: string | null;
    durationMs?: number | null;
}

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
const quote = (value: string) => value.split('\n').map((line) => `> ${line}`).join('\n');
const code = (value: string) => `\`${value.replace(/`/g, "'")}\``;

function toolLine(item: Extract<TranscriptItem, { kind: 'tool' }>): string {
    const { tool } = item;
    const view = describeTool(tool);
    const what = view.server ? `${view.verb} (${view.server})` : view.verb;
    const target = view.target ? ` ${code(view.target.slice(0, 120))}` : '';
    const chips = view.chips.length ? ` (${view.chips.map((chip) => chip.text).join(', ')})` : '';
    const state = tool.isError || tool.status === 'denied' ? ' ✗ failed' : tool.status === 'running' ? ' …' : '';
    const took = tool.durationMs !== undefined && tool.durationMs >= 1000 ? ` · ${duration(tool.durationMs)}` : '';
    return `- ${what}${target}${chips}${state}${took}`;
}

export function sessionToMarkdown(job: ExportJob, session: Session, options: { reasoning?: boolean; task?: boolean } = {}): string {
    const out: string[] = [];
    out.push(`# ${job.sourceRef}${job.issueTitle ? `: ${oneLine(job.issueTitle)}` : ''}`, '');
    const facts = [
        `State: ${job.state.toLowerCase().replace(/_/g, ' ')}`,
        `Repository: ${job.repositoryFullName}`,
        job.agentProvider ? `Provider: ${job.agentProvider}${job.agentModel ? ` (${job.agentModel})` : ''}` : '',
        job.durationMs ? `Took: ${duration(job.durationMs)}` : '',
        session.usage?.totalTokens ? `Tokens: ${session.usage.totalTokens.toLocaleString('en-US')}` : '',
        job.pullRequestUrl ? `Pull request: ${job.pullRequestUrl}` : '',
    ].filter(Boolean);
    out.push(facts.map((fact) => `- ${fact}`).join('\n'), '');

    if (options.task && session.task) out.push('## Task', '', quote(session.task.slice(0, 4000)), '');

    out.push('## Session', '');
    let tools: string[] = [];
    const flush = () => {
        if (tools.length) out.push(tools.join('\n'), '');
        tools = [];
    };
    for (const item of session.items) {
        if (item.kind === 'tool') {
            tools.push(toolLine(item));
            continue;
        }
        flush();
        if (item.kind === 'text') {
            const text = stripSpawnBlocks(item.text);
            if (text) out.push(text, '');
        } else if (item.kind === 'reasoning') {
            if (options.reasoning && item.text.trim()) out.push(quote(`Reasoning: ${item.text.trim().slice(0, 1500)}`), '');
        } else if (item.kind === 'questions') {
            out.push(`**The agent asked${item.answered ? '' : ' (not answered)'}:**`, ...item.questions.map((question, index) => `${index + 1}. ${oneLine(question)}`), '');
        } else if (item.kind === 'present') {
            const card = item.card;
            out.push(`**${card.title || 'Update'}**`, '');
            if (card.body) out.push(card.body, '');
            if (card.progress) out.push(`Progress: ${card.progress.done} of ${card.progress.total}${card.progress.label ? ` (${card.progress.label})` : ''}`, '');
            if (card.facts) out.push(...card.facts.map((fact) => `- ${fact.label}: ${oneLine(fact.value)}`), '');
            if (card.checklist) out.push(...card.checklist.map((entry) => `- [${entry.done ? 'x' : ' '}] ${oneLine(entry.text)}`), '');
            if (card.table) {
                out.push(`| ${card.table.columns.join(' | ')} |`, `| ${card.table.columns.map(() => '---').join(' | ')} |`, ...card.table.rows.map((row) => `| ${card.table!.columns.map((_, index) => oneLine(row[index] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`), '');
            }
            if (card.links) out.push(...card.links.map((link) => `- [${link.label}](${link.url})`), '');
        } else if (item.message && item.tone !== 'plain') {
            out.push(`*${item.title}: ${oneLine(item.message)}*`, '');
        }
    }
    flush();

    if (session.changes.length) {
        out.push('## Changed files', '');
        for (const entry of session.changes) {
            out.push(`**${entry.repository}**`, ...entry.files.map((file) => `- ${file.status} ${code(file.path)} (+${file.additions} −${file.deletions})`), '');
        }
    }
    return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

/** A file name for the download: the ticket reference, safe on every system. */
export const exportFileName = (job: Pick<ExportJob, 'sourceRef'>): string => `${job.sourceRef.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'session'}.md`;

/** The session as JSON, for tooling: the job's facts, the ordered items (tool output left out, as in the Markdown) and the changed files. */
export function sessionToJson(job: ExportJob, session: Session): string {
    const items = session.items.map((item) => {
        if (item.kind === 'tool') {
            const view = describeTool(item.tool);
            return { kind: 'tool', at: item.at, name: item.tool.name, verb: view.verb, target: view.target, status: item.tool.status, failed: Boolean(item.tool.isError) || item.tool.status === 'denied', durationMs: item.tool.durationMs ?? null };
        }
        if (item.kind === 'text') return { kind: 'text', at: item.at, text: stripSpawnBlocks(item.text) };
        if (item.kind === 'reasoning') return { kind: 'reasoning', at: item.at, text: item.text };
        if (item.kind === 'questions') return { kind: 'questions', at: item.at, questions: item.questions, answered: item.answered };
        if (item.kind === 'present') return { kind: 'present', at: item.at, title: item.card.title, body: item.card.body ?? null };
        return { kind: 'notice', at: item.at, type: item.type, title: item.title, message: item.message, tone: item.tone };
    });
    return `${JSON.stringify({ job: { sourceRef: job.sourceRef, title: job.issueTitle, state: job.state, repository: job.repositoryFullName, provider: job.agentProvider ?? null, model: job.agentModel ?? null, pullRequestUrl: job.pullRequestUrl ?? null, durationMs: job.durationMs ?? null }, usage: session.usage, items, changes: session.changes }, null, 2)}\n`;
}

export const exportJsonFileName = (job: Pick<ExportJob, 'sourceRef'>): string => exportFileName(job).replace(/\.md$/, '.json');
