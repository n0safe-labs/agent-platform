// Context management for long sessions. Two stages, cheapest first (both pure, the model call lives in agent-loop.mjs):
//   1. stubOldToolResults: the oldest tool results become one-line stubs; the assistant's decisions, the task and the most
//      recent results stay. The tool call keeps its result (only the content is replaced), so pairing never breaks.
//   2. oldestSpan + progressNote: the oldest third of the conversation is summarised by one tool-less model call into a
//      "Progress so far" note that replaces it. The system prompt and the task (the first two messages) are never in the span.

export const DEFAULT_CONTEXT_BUDGET_TOKENS = 60_000;
export const KEEP_RECENT_TOOL_RESULTS = 8;
const STUB_PREFIX = '[earlier output of ';
export const MIN_STUB_WORTHY_CHARS = 160;
/** AGENT_CONTEXT_BUDGET_TOKENS: tokens (chars/4) the message list may reach before it is compacted. */
export function readContextBudget(env = process.env) {
    const value = Number.parseInt(env.AGENT_CONTEXT_BUDGET_TOKENS ?? '', 10);
    return Number.isFinite(value) ? Math.min(2_000_000, Math.max(2000, value)) : DEFAULT_CONTEXT_BUDGET_TOKENS;
}

/** AGENT_SELF_CHECK=0 turns the "you changed files and ran nothing" reminder off. */
export function readSelfCheck(env = process.env) {
    return String(env.AGENT_SELF_CHECK ?? '').trim() !== '0';
}

export function messageChars(message) {
    let chars = 0;
    if (typeof message?.content === 'string') chars += message.content.length;
    else if (message?.content) chars += JSON.stringify(message.content).length;
    if (Array.isArray(message?.tool_calls)) chars += JSON.stringify(message.tool_calls).length;
    return chars;
}

export const estimateTokens = (messages) => Math.ceil(messages.reduce((sum, message) => sum + messageChars(message), 0) / 4);

const TARGET_KEYS = ['path', 'file_path', 'filePath', 'pattern', 'query', 'command', 'url', 'rev', 'from', 'question', 'name'];

/** "read_file src/a.ts": the tool and the one argument that says what it was about. */
export function describeCall(call) {
    const name = String(call?.function?.name ?? 'tool');
    let args = {};
    try {
        const raw = call?.function?.arguments;
        args = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : (raw ?? {});
    } catch { /* malformed arguments: describe the tool alone */ }
    const key = TARGET_KEYS.find((candidate) => typeof args?.[candidate] === 'string' && args[candidate]);
    const target = key ? String(args[key]).replace(/\s+/g, ' ').slice(0, 80) : '';
    return target ? `${name} ${target}` : name;
}

const sizeLabel = (chars) => (chars >= 1000 ? `${(chars / 1000).toFixed(1)}k chars` : `${chars} chars`);

const callsById = (messages) => {
    const map = new Map();
    for (const message of messages) if (message.role === 'assistant' && Array.isArray(message.tool_calls)) for (const call of message.tool_calls) map.set(String(call.id), call);
    return map;
};

/** The tools and the concrete files/patterns a compacted span looked at, so a summary can keep its citations. */
export function spanSources(span) {
    const tools = new Set();
    const references = new Set();
    for (const message of span) {
        const calls = message.role === 'assistant' && Array.isArray(message.tool_calls) ? message.tool_calls : [];
        for (const call of calls) {
            tools.add(String(call?.function?.name ?? 'tool'));
            let args = {};
            try {
                const raw = call?.function?.arguments;
                args = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : (raw ?? {});
            } catch { /* malformed arguments still leave the tool name */ }
            for (const key of TARGET_KEYS) {
                const value = args?.[key];
                if (typeof value === 'string' && value.trim()) references.add(value.replace(/\s+/g, ' ').slice(0, 160));
            }
            if (Array.isArray(args?.paths)) for (const value of args.paths.slice(0, 20)) if (typeof value === 'string' && value.trim()) references.add(value.slice(0, 160));
        }
    }
    return { tools: [...tools].slice(0, 30), references: [...references].slice(0, 40) };
}

/**
 * Replaces the oldest tool results with stubs until the estimate fits `budgetTokens` (or only the last `keepRecent` are left).
 * Mutates `messages`. Returns the ids of the tool calls whose output is gone, so callers can forget what they cached.
 */
export function stubOldToolResults(messages, { budgetTokens, keepRecent = KEEP_RECENT_TOOL_RESULTS }) {
    const calls = callsById(messages);
    const toolIndexes = messages.flatMap((message, index) => (message.role === 'tool' ? [index] : []));
    const stubbed = [];
    for (const index of toolIndexes.slice(0, Math.max(0, toolIndexes.length - keepRecent))) {
        const message = messages[index];
        const content = typeof message.content === 'string' ? message.content : '';
        if (content.startsWith(STUB_PREFIX) || content.length < MIN_STUB_WORTHY_CHARS) continue;
        const call = calls.get(String(message.tool_call_id));
        messages[index] = { ...message, content: `${STUB_PREFIX}${call ? describeCall(call) : 'a tool'}, ${sizeLabel(content.length)}: summarised away]` };
        stubbed.push(String(message.tool_call_id));
        if (estimateTokens(messages) <= budgetTokens) break;
    }
    return stubbed;
}

/**
 * The messages to summarise: from just after the task to about a third of what follows, moved back so the cut falls before
 * an assistant or user message (a tool call never loses its results) and never into the last `keepRecent` tool results.
 * { start, end } (end exclusive), or null when there is too little to be worth it.
 */
export function oldestSpan(messages, { keepRecent = KEEP_RECENT_TOOL_RESULTS, minMessages = 4 } = {}) {
    const start = 2;
    const region = messages.length - start;
    if (region < 6) return null;
    let end = start + Math.floor(region / 3);
    const toolIndexes = messages.flatMap((message, index) => (message.role === 'tool' ? [index] : []));
    if (toolIndexes.length >= keepRecent) {
        let protectedFrom = toolIndexes[toolIndexes.length - keepRecent];
        while (protectedFrom > start && messages[protectedFrom].role === 'tool') protectedFrom -= 1;
        end = Math.min(end, protectedFrom);
    }
    while (end > start && messages[end]?.role === 'tool') end -= 1;
    return end - start >= minMessages ? { start, end } : null;
}

const cut = (text, max) => {
    const value = String(text ?? '').replace(/\s+/g, ' ').trim();
    return value.length > max ? `${value.slice(0, max)}…` : value;
};

/** The span as plain text for the summariser: decisions in full-ish, tool calls and results clipped. */
export function renderTranscript(span, maxChars = 30_000) {
    const names = callsById(span);
    const lines = [];
    for (const message of span) {
        if (message.role === 'assistant') {
            if (message.content) lines.push(`assistant: ${cut(message.content, 700)}`);
            for (const call of message.tool_calls ?? []) lines.push(`assistant called ${call.function?.name ?? 'tool'}(${cut(typeof call.function?.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function?.arguments ?? {}), 200)})`);
        } else if (message.role === 'tool') {
            const call = names.get(String(message.tool_call_id));
            lines.push(`result of ${call?.function?.name ?? 'tool'}: ${cut(message.content, 320)}`);
        } else {
            lines.push(`${message.role === 'user' ? 'note' : message.role}: ${cut(message.content, 900)}`);
        }
    }
    const text = lines.join('\n');
    return text.length > maxChars ? `${text.slice(0, Math.floor(maxChars * 0.4))}\n[… older part of the transcript left out …]\n${text.slice(text.length - Math.floor(maxChars * 0.6))}` : text;
}

export const PROGRESS_SYSTEM = `You compress the middle of a long software-engineering session so the engineer can keep working with a smaller context.
You get a transcript of the oldest part of the work. Write the "Progress so far" notes, under 350 words, as short bullets in three groups:
- Changed: every file created, edited, moved or deleted, with what was done (exact paths).
- Learned: facts about the code, commands that work or fail, decisions taken and why, constraints found.
- Remaining: what is still open, as far as the transcript shows.
Keep exact file paths, command lines and error messages that matter. Cite the tool and file each fact came from; never drop a path that was read or changed. Do not invent anything, do not give advice, do not repeat the task.`;

/** When the summariser model call fails: a mechanical digest of what the span did, so the context still shrinks. */
export function mechanicalDigest(span) {
    const calls = [];
    for (const message of span) if (message.role === 'assistant') for (const call of message.tool_calls ?? []) calls.push(describeCall(call));
    const unique = [...new Set(calls)].slice(0, 40);
    const { references } = spanSources(span);
    return `Tool calls made (details omitted, the summary model was unavailable): ${unique.join('; ') || 'none'}.${references.length ? ` Sources: ${references.join(', ')}.` : ''}`;
}

const WRITE_TOOL_NAMES = new Set(['write_file', 'replace_in_file', 'delete_file', 'move_file', 'apply_edits', 'synthesize_test']);
const PATH_KEYS = ['path', 'file_path', 'filePath', 'to', 'from'];
const ERROR_PREFIX = /^ERROR:|^The tool failed|^No such |^Not a /i;const STRUCTURE_LIMITS = { decisions: 6, files: 20, errors: 5, chars: 240 };

const oneLine = (value, max = STRUCTURE_LIMITS.chars) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * The facts a summary must not lose, read mechanically from a span: what the assistant decided, which files it wrote,
 * and the errors it saw. Errors are carried as-is (the note does not claim they were fixed). Bounded, so it always fits
 * in a note. Pure.
 */
export function structuredSpan(span) {
    const decisions = [];
    const files = new Set();
    const errors = [];
    for (const message of span) {
        if (message.role === 'assistant') {
            const content = typeof message.content === 'string' ? message.content.trim() : '';
            if (content) decisions.push(oneLine(content));
            for (const call of message.tool_calls ?? []) {
                if (!WRITE_TOOL_NAMES.has(String(call?.function?.name ?? ''))) continue;
                let args = {};
                try {
                    const raw = call?.function?.arguments;
                    args = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : (raw ?? {});
                } catch { /* malformed arguments: nothing to add */ }
                for (const key of PATH_KEYS) if (typeof args?.[key] === 'string' && args[key].trim()) files.add(oneLine(args[key], 160));
            }
        } else if (message.role === 'tool') {
            const content = typeof message.content === 'string' ? message.content : '';
            if (ERROR_PREFIX.test(content.trim())) errors.push(oneLine(content));
        }
    }
    return { decisions: decisions.slice(-STRUCTURE_LIMITS.decisions), files: [...files].slice(0, STRUCTURE_LIMITS.files), errors: errors.slice(-STRUCTURE_LIMITS.errors) };
}

/** Adds a span's structured state to what earlier compactions already carried. Bounded. */
export function mergeStructure(carried, next) {
    const merge = (left = [], right = [], max) => [...new Set([...left, ...right])].slice(-max);
    return {
        decisions: merge(carried?.decisions, next?.decisions, STRUCTURE_LIMITS.decisions),
        files: merge(carried?.files, next?.files, STRUCTURE_LIMITS.files),
        errors: merge(carried?.errors, next?.errors, STRUCTURE_LIMITS.errors),
    };
}

/** The structured block of a progress note; empty when nothing was extracted. */
export function renderStructure(structure) {
    if (!structure) return [];
    const lines = [];
    if (structure.decisions?.length) lines.push('Decisions carried over:', ...structure.decisions.map((entry) => `- ${entry}`));
    if (structure.files?.length) lines.push('Files touched:', structure.files.map((entry) => `\`${entry}\``).join(', '));
    if (structure.errors?.length) lines.push('Errors seen (check whether they were fixed):', ...structure.errors.map((entry) => `- ${entry}`));
    if (!lines.length) return [];
    const text = `Structured state (extracted mechanically; the summary above may omit it):\n${lines.join('\n')}`;
    return [text.length > 2000 ? `${text.slice(0, 2000)}…` : text];
}

/**
 * The note that replaces the summarised span. A todo list, when there is one, is carried verbatim: it is never
 * summarised away. `structure` keeps decisions, touched files and unresolved errors even when the summariser forgets.
 */
export function progressNote(summary, todos, sources, structure = null) {
    const lines = ['[platform note] Progress so far (the earliest part of this session was summarised to save context; your task above is unchanged):', String(summary ?? '').trim()];
    if (todos) lines.push('', `Current todo list (latest todo_write): ${typeof todos === 'string' ? todos : JSON.stringify(todos)}`);
    if (sources && (sources.tools?.length || sources.references?.length)) {
        lines.push('', 'Sources carried over from the compacted part (cite these paths rather than re-reading blindly):');
        if (sources.tools?.length) lines.push(`- tools: ${sources.tools.join(', ')}`);
        if (sources.references?.length) lines.push(`- files/patterns: ${sources.references.join(', ')}`);
    }
    lines.push(...renderStructure(structure).flatMap((block) => ['', block]));
    return lines.join('\n');
}

/** Replaces the span by the single note. Mutates and returns the messages. */
export function applySummary(messages, { start, end }, note) {
    messages.splice(start, end - start, { role: 'user', content: note });
    return messages;
}
