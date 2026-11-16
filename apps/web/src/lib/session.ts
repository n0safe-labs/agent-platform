import type { InferContractRouterOutputs } from '@orpc/contract';
import { parsePresentCard, parseQuestionForm, type AppContract, type PresentCard, type QuestionForm } from '@agent-platform/api-contracts';
import { eventKind } from './format';

export type JobEvent = InferContractRouterOutputs<AppContract>['agentJobs']['events']['events'][number];

export type ToolPart = { kind: 'tool'; id: string; name: string; status: 'running' | 'done' | 'denied' | 'stopped'; startedAt: string; endedAt?: string; durationMs?: number; input?: string; output?: string; isError?: boolean };
type TextPart = { kind: 'text'; text: string };
type ReasoningPart = { kind: 'reasoning'; text: string };
export type SessionTurn = { id: string; startedAt: string; endedAt?: string; parts: Array<TextPart | ReasoningPart | ToolPart> };

export type Usage = { promptTokens: number; completionTokens: number; totalTokens: number; requests: number };
export type FileChange = { path: string; status: 'added' | 'modified' | 'deleted'; additions: number; deletions: number; binary?: boolean };
export type RepoChanges = { repository: string; codePlatform?: string; files: FileChange[]; total: number };
export type CreatedIssue = { platform: string; repository: string; number: number; url: string | null; viaLink: string | null; at: string };
export type NoticeTone = 'ok' | 'err' | 'warn' | 'info' | 'plain';

/** The transcript as one ordered list: what a reader scrolls through, filters and searches. */
export type TranscriptItem = { key: string; at: string } & (
    | { kind: 'text'; text: string }
    | { kind: 'reasoning'; text: string }
    | { kind: 'tool'; tool: ToolPart }
    | { kind: 'questions'; questions: string[]; answered: boolean; /** The guided form, when the agent asked one (the labels above are then just its summary). */ form?: QuestionForm }
    | { kind: 'present'; card: PresentCard }
    | { kind: 'notice'; event: JobEvent; type: string; title: string; tone: NoticeTone; message: string | null }
);

export type Session = {
    turns: SessionTurn[];
    items: TranscriptItem[];
    startedAt: string | null;
    endedAt: string | null;
    toolCount: number;
    toolErrors: number;
    /** The exact instructions sent to the agent, when the controller recorded them. */
    task: string | null;
    /** Last `agent.usage` (cumulative); null when the provider reported none. */
    usage: Usage | null;
    changes: RepoChanges[];
    seeded: Array<{ codePlatform?: string; repository: string; access?: string; via?: string }>;
    issues: CreatedIssue[];
    refused: Array<{ message: string; at: string }>;
    spawnedChildIds: string[];
};

// Events that are the agent's own conversation (folded into turns) or data for the summary, not notices.
const SESSION_EVENT = /^agent\.(turn\.|tool\.|reasoning$|prompt$|usage$|questions$|present$|reflection\.)/;
/** Telemetry rows are for the Flow/telemetry panels, not the chat transcript. */
const TELEMETRY_EVENT = /^agent\.(span|retry|breaker|call|budget|tool_audit)$/;
const AGENT_EVENT = /^agent\.(turn\.|tool\.|reasoning$)/;

/** The built-in agent's own progress notices: plain labels instead of raw event types. */
const NOTICE_KIND: Record<string, { title: string; tone: NoticeTone }> = {
    context_compacted: { title: 'Context compacted', tone: 'info' },
    repeated_call: { title: 'Repeated tool call', tone: 'warn' },
    repeated_error: { title: 'Repeated error', tone: 'warn' },
    budget_remaining: { title: 'Step budget remaining', tone: 'warn' },
    budget_wrap_up: { title: 'Wrapping up', tone: 'warn' },
    final_steps: { title: 'Final steps', tone: 'info' },
    self_check: { title: 'Self-check', tone: 'info' },
};

const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
/** A tool's input/output arrive as a string, or as an object some hosts forward as-is. */
const blob = (value: unknown): string | undefined => (typeof value === 'string' ? value || undefined : value && typeof value === 'object' ? JSON.stringify(value) : undefined);

function parseChanges(payload: Record<string, unknown> | null): RepoChanges[] {
    if (!payload) return [];
    const files = (list: unknown): FileChange[] =>
        Array.isArray(list)
            ? list.flatMap((entry) => {
                  const file = entry as Record<string, unknown> | null;
                  const path = str(file?.path);
                  if (!file || !path) return [];
                  const status = file.status === 'added' || file.status === 'deleted' ? file.status : 'modified';
                  return [{ path, status, additions: num(file.additions), deletions: num(file.deletions), binary: file.binary === true }];
              })
            : [];
    const main = files(payload.files);
    const result: RepoChanges[] = [];
    if (str(payload.repository) && main.length) result.push({ repository: String(payload.repository), files: main, total: num(payload.total) || main.length });
    if (Array.isArray(payload.others)) {
        for (const other of payload.others as Array<Record<string, unknown>>) {
            const list = files(other?.files);
            if (str(other?.repository) && list.length) result.push({ repository: String(other.repository), codePlatform: str(other.codePlugin) ?? str(other.codePlatform), files: list, total: list.length });
        }
    }
    return result;
}

/**
 * Every event folded into one model: agent turns (text, reasoning, tool calls with timing), the ordered transcript with
 * system notices and questions, usage, changed files, created issues and spawned sub-agents.
 */
export function buildSession(events: JobEvent[], live = false): Session {
    const turns: SessionTurn[] = [];
    const items: TranscriptItem[] = [];
    const tools = new Map<string, ToolPart>();
    const changes = new Map<string, RepoChanges>();
    const issues: CreatedIssue[] = [];
    const refused: Session['refused'] = [];
    const spawnedChildIds: string[] = [];
    let seeded: Session['seeded'] = [];
    let usage: Usage | null = null;
    let current: SessionTurn | null = null;
    let open = null as TranscriptItem | null; // the last item: consecutive deltas extend it
    let startedAt: string | null = null;
    let endedAt: string | null = null;
    let task: string | null = null;
    let toolErrors = 0;

    const push = (item: TranscriptItem) => {
        items.push(item);
        open = item;
    };

    for (const event of events) {
        const payload = event.payload;
        if (event.type === 'agent.prompt') {
            const prompt = payload?.prompt;
            if (typeof prompt === 'string' && prompt.trim()) task = prompt;
        } else if (event.type === 'agent.usage' && payload) {
            const next = { promptTokens: num(payload.promptTokens), completionTokens: num(payload.completionTokens), totalTokens: num(payload.totalTokens), requests: num(payload.requests) };
            if (next.totalTokens || next.promptTokens || next.completionTokens || next.requests) usage = { ...next, totalTokens: next.totalTokens || next.promptTokens + next.completionTokens };
        } else if (event.type === 'publication.changes') {
            for (const entry of parseChanges(payload)) changes.set(entry.repository, entry);
        } else if (event.type === 'workspace.seeded' && Array.isArray(payload?.repositories)) {
            seeded = (payload.repositories as Array<Record<string, unknown>>).flatMap((entry) => (str(entry?.repository) ? [{ codePlatform: str(entry.codePlugin), repository: String(entry.repository), access: str(entry.access), via: str(entry.via) }] : []));
        } else if (event.type === 'agent.issue_created' && payload) {
            issues.push({ platform: str(payload.platform) ?? '', repository: str(payload.repository) ?? '', number: num(payload.number), url: str(payload.url) ?? null, viaLink: str(payload.viaLink) ?? null, at: event.createdAt });
        } else if (event.type === 'agent.spawn_refused') {
            refused.push({ message: event.message ?? 'A sub-agent request was refused', at: event.createdAt });
        } else if (event.type === 'job.sub_agent_spawned' && str(payload?.childJobId)) {
            spawnedChildIds.push(String(payload?.childJobId));
        } else if (event.type === 'agent.present') {
            // The API validated the card when it stored it; parsing again only guards against an old or odd payload.
            const card = parsePresentCard(payload?.card);
            if (card) {
                // A card with a key (the plan) is one living card: the newest replaces the older one in place.
                const index = card.key ? items.findIndex((item) => item.kind === 'present' && item.card.key === card.key) : -1;
                if (index >= 0) {
                    const existing = items[index];
                    items[index] = { kind: 'present', key: existing.key, at: existing.at, card };
                    open = null;
                } else push({ kind: 'present', key: `p-${event.id}`, at: event.createdAt, card });
            }
        } else if (event.type === 'agent.questions') {
            const questions = Array.isArray(payload?.questions) ? (payload.questions as unknown[]).filter((question): question is string => typeof question === 'string') : [];
            // The API validated the form when it stored it; parsing again only guards against an old or odd payload.
            const form = payload?.form ? (parseQuestionForm(payload.form).form ?? undefined) : undefined;
            if (questions.length) push({ kind: 'questions', key: `q-${event.id}`, at: event.createdAt, questions, answered: false, ...(form ? { form } : {}) });
        } else if (event.type === 'job.input_provided') {
            for (const item of items) if (item.kind === 'questions') item.answered = true;
        } else if (event.type === 'agent.notice' && payload?.notice) {
            const notice = payload.notice as { kind?: unknown; text?: unknown; step?: unknown };
            const kind = typeof notice.kind === 'string' ? notice.kind : '';
            const text = typeof notice.text === 'string' ? notice.text.trim() : '';
            if (text) {
                const label = NOTICE_KIND[kind] ?? 'Agent notice';
                const previous = items[items.length - 1];
                const duplicate = previous?.kind === 'notice' && previous.title === label.title && previous.message === text;
                if (!duplicate) push({ kind: 'notice', key: `n-${event.id}`, at: event.createdAt, event, type: event.type, title: label.title, tone: label.tone, message: text });
            }
            continue;
        }

        if (TELEMETRY_EVENT.test(event.type)) continue;
        if (!AGENT_EVENT.test(event.type)) {
            // Everything else that is news to a reader becomes a small marker (debug noise stays in the timeline).
            if (!SESSION_EVENT.test(event.type) && event.level !== 'debug') {
                const kind = eventKind(event.type, event.level);
                push({ kind: 'notice', key: `n-${event.id}`, at: event.createdAt, event, type: event.type, title: kind.title, tone: kind.tone === 'accent' ? 'info' : kind.tone, message: event.message && event.message !== kind.title ? event.message : null });
            }
            continue;
        }
        startedAt ??= event.createdAt;
        endedAt = event.createdAt;
        if (event.type === 'agent.turn.started') {
            current = { id: String(payload?.turnId ?? event.id), startedAt: event.createdAt, parts: [] };
            turns.push(current);
            open = null;
            continue;
        }
        if (!current) {
            current = { id: `turn-${event.seq}`, startedAt: event.createdAt, parts: [] };
            turns.push(current);
        }
        if (event.type === 'agent.turn.delta') {
            const content = String(payload?.content ?? '');
            if (!content) continue;
            const last = current.parts[current.parts.length - 1];
            if (last?.kind === 'text') last.text += content;
            else current.parts.push({ kind: 'text', text: content });
            if (open?.kind === 'text') open.text += content;
            else push({ kind: 'text', key: `m-${event.id}`, at: event.createdAt, text: content });
        } else if (event.type === 'agent.reasoning') {
            const content = String(payload?.content ?? '');
            if (!content) continue;
            const last = current.parts[current.parts.length - 1];
            if (last?.kind === 'reasoning') last.text += content;
            else current.parts.push({ kind: 'reasoning', text: content });
            if (open?.kind === 'reasoning') open.text += content;
            else push({ kind: 'reasoning', key: `r-${event.id}`, at: event.createdAt, text: content });
        } else if (event.type === 'agent.tool.started') {
            const id = String(payload?.toolCallId ?? '');
            if (!id || tools.has(id)) continue; // no id cannot be matched; the host may announce a call twice
            const input = blob(payload?.input);
            const tool: ToolPart = { kind: 'tool', id, name: String(payload?.toolName ?? payload?.name ?? 'tool'), status: 'running', startedAt: event.createdAt, ...(input ? { input } : {}) };
            tools.set(id, tool);
            current.parts.push(tool);
            push({ kind: 'tool', key: `t-${id}`, at: event.createdAt, tool });
        } else if (event.type === 'agent.tool.completed' || event.type === 'agent.tool.ready' || event.type === 'agent.tool.confirmation') {
            const id = String(payload?.toolCallId ?? '');
            if (!id) continue;
            let tool = tools.get(id);
            if (!tool) {
                // A terminal event whose start was lost: show it rather than dropping the call.
                tool = { kind: 'tool', id, name: 'tool', status: 'running', startedAt: event.createdAt };
                tools.set(id, tool);
                current.parts.push(tool);
                push({ kind: 'tool', key: `t-${id}`, at: event.createdAt, tool });
            }
            if (event.type === 'agent.tool.ready') continue;
            // A denial is final: a later "completed" must not turn it into a success.
            if (tool.status === 'denied') continue;
            if (event.type === 'agent.tool.confirmation') {
                // Approval is not completion: the tool still has to run.
                if (payload?.approved === false) {
                    tool.status = 'denied';
                    tool.endedAt = event.createdAt;
                }
                continue;
            }
            tool.endedAt = event.createdAt;
            tool.status = 'done';
            const output = blob(payload?.output);
            if (output) tool.output = output;
            if (payload?.isError === true) tool.isError = true;
        } else if (event.type === 'agent.turn.completed') {
            current.endedAt = event.createdAt;
            current = null;
            open = null;
        }
    }
    for (const tool of tools.values()) {
        // A finished job cannot still be running a tool: the host never sent its end (failed/cancelled mid-turn).
        if (!live && tool.status === 'running') tool.status = 'stopped';
        if (tool.endedAt) tool.durationMs = Math.max(0, new Date(tool.endedAt).getTime() - new Date(tool.startedAt).getTime());
        if (tool.isError || tool.status === 'denied') toolErrors += 1;
    }
    return { turns, items, startedAt, endedAt, toolCount: tools.size, toolErrors, task, usage, changes: [...changes.values()], seeded, issues, refused, spawnedChildIds };
}

export type TranscriptFilter = 'messages' | 'tools' | 'reasoning' | 'system';
export const ALL_FILTERS: TranscriptFilter[] = ['messages', 'tools', 'reasoning', 'system'];

export const itemCategory = (item: TranscriptItem): TranscriptFilter =>
    item.kind === 'text' || item.kind === 'questions' || item.kind === 'present' ? 'messages' : item.kind === 'tool' ? 'tools' : item.kind === 'reasoning' ? 'reasoning' : 'system';

/** The text a search looks at: what a reader can see, including tool input and output. */
export const itemText = (item: TranscriptItem): string =>
    item.kind === 'text' || item.kind === 'reasoning'
        ? item.text
        : item.kind === 'present'
          ? [item.card.title, item.card.body, ...(item.card.facts ?? []).map((fact) => `${fact.label} ${fact.value}`), ...(item.card.checklist ?? []).map((entry) => entry.text)].filter(Boolean).join(' ')
          : item.kind === 'tool'
          ? `${item.tool.name} ${item.tool.input ?? ''} ${item.tool.output ?? ''}`
          : item.kind === 'questions'
            ? item.questions.join(' ')
            : `${item.title} ${item.message ?? ''}`;

export function filterItems(items: TranscriptItem[], enabled: readonly TranscriptFilter[], query = ''): TranscriptItem[] {
    const needle = query.trim().toLowerCase();
    return items.filter((item) => enabled.includes(itemCategory(item)) && (!needle || itemText(item).toLowerCase().includes(needle)));
}

export const changeTotals = (changes: RepoChanges[]) => {
    const files = changes.flatMap((entry) => entry.files);
    return { files: changes.reduce((sum, entry) => sum + Math.max(entry.total, entry.files.length), 0), additions: files.reduce((sum, file) => sum + file.additions, 0), deletions: files.reduce((sum, file) => sum + file.deletions, 0) };
};

/** The sub-agent request block is a directive for the controller, not part of the answer shown to people. */
export const stripSpawnBlocks = (text: string): string => text.replace(/```agent-spawn[ \t]*\r?\n[\s\S]*?```/g, '').trim();

/** The human-readable outcome the agent finished with: its last text, not every intermediate line. */
export function finalText(session: Session): string {
    for (const turn of [...session.turns].reverse()) {
        for (const part of [...turn.parts].reverse()) {
            if (part.kind === 'text' && stripSpawnBlocks(part.text).trim()) return stripSpawnBlocks(part.text);
        }
    }
    return '';
}

const inputObject = (raw?: string): Record<string, unknown> => {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
};

/** What the session did, for a structured end state: tools by kind, files touched, commands run. */
export function sessionActivity(session: Session): {
    tools: Array<{ name: string; count: number; failed: number }>;
    files: Array<{ path: string; edits: number; reads: number }>;
    commands: Array<{ command: string; ok: boolean }>;
} {
    const tools = new Map<string, { name: string; count: number; failed: number }>();
    const files = new Map<string, { path: string; edits: number; reads: number }>();
    const commands: Array<{ command: string; ok: boolean }> = [];
    const writeTools = /write|edit|replace|patch|create/i;

    for (const turn of session.turns) {
        for (const part of turn.parts) {
            if (part.kind !== 'tool') continue;
            const tool = tools.get(part.name) ?? { name: part.name, count: 0, failed: 0 };
            tool.count += 1;
            if (part.isError) tool.failed += 1;
            tools.set(part.name, tool);

            const input = inputObject(part.input);
            const path = [input.path, input.file_path, input.filePath, input.target_file].find((value): value is string => typeof value === 'string' && value.length > 0 && value !== '/workspace' && value !== '.');
            if (path) {
                const display = path.replace(/^\/workspace\//, '');
                const file = files.get(display) ?? { path: display, edits: 0, reads: 0 };
                if (writeTools.test(part.name)) file.edits += 1;
                else file.reads += 1;
                files.set(path, file);
            }
            if (typeof input.command === 'string' && input.command.trim()) commands.push({ command: input.command.trim(), ok: !part.isError });
        }
    }
    return {
        tools: [...tools.values()].sort((a, b) => b.count - a.count),
        files: [...files.values()].sort((a, b) => b.edits - a.edits),
        commands,
    };
}
