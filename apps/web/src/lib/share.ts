/** A redacted, shareable transcript of a conversation, built in the browser: a file to copy or download, never a public link. */

import { stripContext } from './assistant';

export interface ShareOptions {
    /** Keep the tool steps (what the assistant looked up) in the transcript. */
    includeToolSteps: boolean;
    /** Keep fenced code and documents the assistant wrote. */
    includeArtifacts: boolean;
}

export const DEFAULT_SHARE_OPTIONS: ShareOptions = { includeToolSteps: false, includeArtifacts: true };

/** The shape the transcript needs; the generated message type satisfies it. */
export interface ShareMessage {
    id: string;
    role: string;
    content: string;
    createdAt: string;
    toolName?: string | null;
    tool?: { label?: string | null; status?: string | null; error?: string | null } | null;
}

const RULES: Array<[RegExp, string]> = [
    [/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]'],
    [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
    [/\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|glpat|xox[abpr])[-_][A-Za-z0-9_-]{10,}/g, '[redacted]'],
    [/(^|[\s(])(?:\/home|\/Users)\/[^\s)]+/gm, '$1[path]'],
];

const SECRET = /\b(password|passwd|secret|token|api[_-]?key)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi;

/** Emails, credentials and local home paths masked; code, names and prose stay as they are. */
export function redactText(text: string): string {
    let out = text ?? '';
    for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
    return out.replace(SECRET, (_match: string, key: string, separator: string) => `${key}${separator}[redacted]`);
}

const ARTIFACT = /```[\s\S]*?```/g;

/** The assistant's message without the code and documents it wrote. */
export function withoutArtifacts(content: string): string {
    return content.replace(ARTIFACT, '_[artifact omitted]_').replace(/\n{3,}/g, '\n\n').trim();
}

const ROLE: Record<string, string> = { user: 'You', assistant: 'Assistant', tool: 'Tool' };

export interface ShareInput {
    title: string;
    scope?: string | null;
    messages: ReadonlyArray<ShareMessage>;
}

/**
 * The transcript as markdown: a labelled export (no public link), one section per message, redacted. Tool steps are left out
 * unless asked for; artifacts can be left out too, which keeps the prose and drops the code.
 */
export function shareTranscript(input: ShareInput, options: ShareOptions = DEFAULT_SHARE_OPTIONS, now = new Date()): string {
    const title = redactText(input.title.trim()) || 'Conversation';
    const scope = input.scope ? redactText(input.scope.trim()) : '';
    const lines: string[] = [`# ${title}`, ''];
    lines.push('_Shareable export of an assistant conversation. This is a file, not a public link: check it before sending it anywhere._');
    lines.push('');
    lines.push('_Redacted: emails, credentials and local paths are masked._');
    lines.push(`_Exported ${now.toISOString().slice(0, 10)}${scope ? ` · ${scope}` : ''}._`);
    lines.push('');
    if (!options.includeToolSteps) lines.push('_Tool calls are left out._', '');
    if (!options.includeArtifacts) lines.push('_Code and artifacts are left out._', '');
    for (const message of input.messages) {
        if (message.role === 'tool') {
            if (!options.includeToolSteps) continue;
            const label = message.tool?.label?.trim() || message.toolName?.trim() || 'Tool step';
            const status = message.tool?.status === 'error' ? ' (failed)' : '';
            lines.push(`> _${redactText(label)}${status}_`);
            if (message.tool?.error) lines.push('> ', `> ${redactText(message.tool.error)}`);
            lines.push('');
            continue;
        }
        const body = stripContext(message.content ?? '').trim();
        if (!body) continue;
        const text = options.includeArtifacts ? body : withoutArtifacts(body);
        if (!text) continue;
        lines.push(`## ${ROLE[message.role] ?? message.role}`, '');
        lines.push(redactText(text), '');
    }
    return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}
