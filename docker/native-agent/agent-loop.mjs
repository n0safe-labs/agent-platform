// The native agent loop: drive any OpenAI-compatible chat-completions endpoint with function calling until the
// model answers without asking for a tool. Provider-agnostic on purpose (9router, LiteLLM, vLLM, Ollama, OpenAI...).
const DEFAULT_SYSTEM_PROMPT = `You are an autonomous software engineering agent working inside a git checkout at /workspace.
Work like a careful engineer: read the code, make the smallest correct change, run the project's tests or linters when they exist, and fix what you break.
Rules:
- Use the tools to inspect and change files. Never invent file contents.
- Do not run git commit, git push or anything that changes git history or remotes; the platform collects your changes from the working tree.
- Never read, print or write secrets. Never attempt to reach services other than what the task needs.
- If the request is ambiguous or lacks information only the requester has, call request_information instead of guessing: a few precise questions, as a form when it helps (choices, scales, confirmations, steps, a short HTML explanation beside a question).
- Reference checkouts in /workspace/.scope are read-only context. Other repositories you were granted write access to are under /workspace/.repos/<name>: change them like the main one, each in the right repository. You may use no other repository; if the task needs one, say so and ask for access as the task prompt describes instead of working around it.
- Before your first tool call, and whenever you change direction, say in one sentence what you are about to do and why. It is shown in the session.
- When you are done, answer (no tool call) in proportion to the task: one or two sentences for a trivial change, a short note for a real one. Use the headings "What changed", "How it was verified" and "Notes" only when each has something to say, and leave out any that would be empty. Never restate the ticket and never pad. If the task asks for a review or triage, put the findings there instead.

Visuals, only when they earn their place:
- Most answers need none. A small fix, a rename or a one-line change never gets a diagram or a demo, and neither does a summary that is already clear in words.
- Use a diagram only when structure is the point and prose would be longer or less clear: how components call each other, a data flow, a state machine, the before and after of a refactor. A fenced mermaid block, valid syntax, plain words as labels.
- Use a small interactive demo only when seeing or touching the behaviour explains it better than words: a fenced html block holding one self-contained document (inline CSS and JS, no network, under about 200 lines).
- You may include several when each shows something different and useful; never two that show the same thing, and never one to fill a section. Put each after the explanation it supports, not instead of it.
- The same holds for comments you post and for pull request text: nothing visual unless it helps a reviewer understand what the change alone does not show.`;

// The harness plugin (editable in the dashboard) sends the full prompt for the job; this is the fallback.
const SYSTEM_PROMPT = (process.env.AGENT_SYSTEM_PROMPT || '').trim() || DEFAULT_SYSTEM_PROMPT;

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

const QUESTION_TYPES = ['text', 'textarea', 'single', 'multi', 'autocomplete', 'boolean', 'confirm', 'number', 'scale', 'date', 'ranking', 'code', 'custom', 'info'];

/** One question of a guided form, as the model is told about it. The controller validates the real thing. */
const QUESTION_SCHEMA = {
    type: 'object',
    properties: {
        id: { type: 'string', description: 'Short identifier (letters, digits, underscore). Needed when another question refers to it with showIf.' },
        type: { type: 'string', enum: QUESTION_TYPES, description: 'text: one line. textarea: several lines. single: pick one option. multi: pick several. autocomplete: search a long list (allowCustom to accept a value not in it). boolean: yes/no. confirm: approve/decline something you describe. number. scale: whole-number rating (min..max, default 1..5). date. ranking: order all options. code: monospace text. custom: your own HTML widget posts the answer. info: display only.' },
        label: { type: 'string', description: 'The question, in one clear sentence.' },
        help: { type: 'string', description: 'Optional hint under the question.' },
        html: { type: 'string', description: 'Optional explanation shown beside the question, as one self-contained HTML document (inline CSS/JS, no network). It runs sandboxed. For type custom it must post the answer: parent.postMessage({ answer: <value> }, "*").' },
        required: { type: 'boolean', description: 'Default true.' },
        default: { description: 'Pre-filled answer.' },
        placeholder: { type: 'string' },
        options: { type: 'array', items: { type: 'object', properties: { value: { type: 'string' }, label: { type: 'string' }, description: { type: 'string' } }, required: ['value'] }, description: 'For single, multi, autocomplete, ranking.' },
        style: { type: 'string', enum: ['radio', 'select', 'cards'], description: 'How a single choice looks.' },
        min: { type: 'number' }, max: { type: 'number' }, step: { type: 'number' }, unit: { type: 'string' },
        maxLength: { type: 'integer' }, pattern: { type: 'string', description: 'Regular expression the text must match.' }, patternHint: { type: 'string' },
        allowCustom: { type: 'boolean' }, multiple: { type: 'boolean', description: 'autocomplete: several values.' },
        language: { type: 'string', description: 'code: language name.' },
        labels: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2, description: 'scale: what the low and the high end mean.' },
        showIf: { type: 'object', properties: { question: { type: 'string' }, equals: {}, notEquals: {} }, required: ['question'], description: 'Show only when an EARLIER question has this answer.' },
    },
    required: ['label'],
};

/**
 * The model settings the operator configured on the provider, read from the worker's environment: how long one request
 * may take, how often it is retried, and the generation parameters (left out entirely when not set, so a provider that
 * does not know one is never sent it). Out-of-range values are brought to the nearest allowed one, never trusted.
 */
export function readModelSettings(env = process.env) {
    const int = (name, min, max) => {
        const value = Number.parseInt(env[name] ?? '', 10);
        return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined;
    };
    const temperature = Number.parseFloat(env.AGENT_TEMPERATURE ?? '');
    const effort = ['low', 'medium', 'high'].includes(env.AGENT_REASONING_EFFORT) ? env.AGENT_REASONING_EFFORT : undefined;
    const timeoutSeconds = int('AGENT_REQUEST_TIMEOUT_SECONDS', 10, 900);
    return {
        requestTimeoutMs: timeoutSeconds === undefined ? undefined : timeoutSeconds * 1000,
        maxRetries: int('AGENT_MODEL_RETRIES', 0, 6),
        generation: {
            ...(Number.isFinite(temperature) ? { temperature: Math.min(2, Math.max(0, temperature)) } : {}),
            ...(int('AGENT_MAX_OUTPUT_TOKENS', 256, 200_000) !== undefined ? { maxTokens: int('AGENT_MAX_OUTPUT_TOKENS', 256, 200_000) } : {}),
            ...(effort ? { reasoningEffort: effort } : {}),
        },
    };
}

/** The request-body fields for the generation settings (OpenAI-compatible names). */
export function generationBody({ temperature, maxTokens, reasoningEffort } = {}) {
    return {
        ...(temperature !== undefined ? { temperature } : {}),
        ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    };
}

/** Offered to the model on every run; handled by the loop itself, never by the tool dispatcher. */

/** Tools of the read-only explorer (internal names): no web, no writes, no shell, and no `explore` of its own. */
export const EXPLORE_TOOLS = ['list_files', 'read_file', 'search', 'find_files', 'outline', 'git_log', 'git_show', 'git_blame'];
export const EXPLORE_MAX_ANSWER = 4000;
export const DEFAULT_EXPLORE_STEPS = 12;

/** AGENT_EXPLORE / AGENT_EXPLORE_STEPS -> { enabled, steps }. On unless AGENT_EXPLORE=0. */
export function readExploreSettings(env = process.env) {
    const steps = Number.parseInt(env.AGENT_EXPLORE_STEPS ?? '', 10);
    return { enabled: String(env.AGENT_EXPLORE ?? '').trim() !== '0', steps: Number.isFinite(steps) ? Math.min(40, Math.max(3, steps)) : DEFAULT_EXPLORE_STEPS };
}

export const EXPLORE = {
    type: 'function',
    function: {
        name: 'explore',
        description:
            'Ask a read-only sub-agent to investigate the repository and answer a question ("where is X handled?", "how does Y flow from A to B?", "which tests cover Z?"). ' +
            'It reads and searches with its own fresh context and returns a short answer with file paths, so a large search does not fill yours. It cannot change anything or use the web. Ask one focused question per call.',
        parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'], additionalProperties: false },
    },
};

export const EXPLORE_SYSTEM = `You are a code explorer helping a colleague who works in the git checkout at /workspace.
You can only read (list, read, search, outline, git history). You cannot change anything and must not try.
Answer the question you were asked, nothing else: find the relevant code with your tools, then reply with a short, concrete answer (under 400 words) that cites real paths and line numbers you actually saw. Say plainly what you could not find. Do not paste long code, do not pad.`;

export const REQUEST_INFORMATION = {
    type: 'function',
    function: {
        name: 'request_information',
        description:
            'Ask the requester for missing information instead of guessing. Use only when the task is ambiguous, missing required details, or a decision only the requester can make. Do not use for anything you can find in the repository yourself. ' +
            'Prefer the most helpful kind of question: offer options (single/multi/autocomplete) when the answers are a known set, a scale or number for judgements, confirm for risky steps, ranking for priorities, and add an html explanation when a picture or a short demo helps the person decide. ' +
            'Ask a few related questions at once (steps group them into a short wizard; showIf skips questions that no longer apply). Keep it short: people answer in a form.',
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string', description: 'Heading of the form.' },
                intro: { type: 'string', description: 'One or two sentences on why you are asking.' },
                questions: { type: 'array', items: QUESTION_SCHEMA, minItems: 1, maxItems: 20, description: 'The questions (one step).' },
                steps: {
                    type: 'array',
                    maxItems: 8,
                    items: { type: 'object', properties: { title: { type: 'string' }, description: { type: 'string' }, html: { type: 'string' }, questions: { type: 'array', items: QUESTION_SCHEMA, minItems: 1, maxItems: 8 } }, required: ['questions'] },
                    description: 'Use instead of `questions` for a multi-step form.',
                },
            },
            additionalProperties: false,
        },
    },
};

const MAX_QUESTIONS = 5;
const MAX_QUESTION_CHARS = 500;

function normalizeQuestions(value) {
    const list = Array.isArray(value) ? value : [];
    return list
        .filter((question) => typeof question === 'string')
        .map((question) => question.trim().slice(0, MAX_QUESTION_CHARS))
        .filter(Boolean)
        .slice(0, MAX_QUESTIONS);
}

/**
 * What the model asked: plain strings stay the simple list they always were; objects, steps, a title or an intro make a
 * guided form, passed on as written (the controller validates and shows it). `questions` is the plain list of labels
 * for places that can only show text.
 */
export function buildAsk(args) {
    const input = args && typeof args === 'object' ? args : {};
    const labelOf = (entry) => (typeof entry === 'string' ? entry : typeof entry?.label === 'string' ? entry.label : '');
    const clean = (list, max) => list.map((entry) => String(labelOf(entry)).trim().slice(0, MAX_QUESTION_CHARS)).filter(Boolean).slice(0, max);
    if (Array.isArray(input.steps) && input.steps.length) {
        const all = input.steps.flatMap((step) => (Array.isArray(step?.questions) ? step.questions : []));
        const questions = clean(all, 20);
        return questions.length ? { questions, form: { title: input.title, intro: input.intro, steps: input.steps } } : { questions: [], form: null };
    }
    const list = Array.isArray(input.questions) ? input.questions : [];
    if (list.some((entry) => entry && typeof entry === 'object') || input.title || input.intro) {
        const questions = clean(list, 20);
        return questions.length ? { questions, form: { title: input.title, intro: input.intro, questions: list } } : { questions: [], form: null };
    }
    return { questions: normalizeQuestions(list), form: null };
}

/** Offered only when the project lets the agent ask for repositories. Handled by the loop: the turn ends on the request. */
export const REQUEST_ACCESS = {
    type: 'function',
    function: {
        name: 'request_access',
        description:
            'Ask for access to another repository when the real work belongs there (the ticket is about a service or library you were not given), or when you need write access to one you can only read. ' +
            'Do this EARLY, before changing anything: your changes so far are discarded and the task runs again with what is granted. ' +
            'Ask for "read" to look at it, "write" to change it (changes become their own draft pull/merge request). Ask only for what the task needs.',
        parameters: {
            type: 'object',
            properties: {
                requests: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 5,
                    items: {
                        type: 'object',
                        properties: {
                            repository: { type: 'string', description: 'Full name, for example acme/admin-api (nested groups allowed on GitLab).' },
                            platform: { type: 'string', description: 'The code platform id (github, gitlab...) when it is not the one you work on.' },
                            access: { type: 'string', enum: ['read', 'write'] },
                            reason: { type: 'string', description: 'One sentence: why the task needs it.' },
                        },
                        required: ['repository', 'access', 'reason'],
                    },
                },
            },
            required: ['requests'],
            additionalProperties: false,
        },
    },
};

/** Offered only when the platform can decide on capability requests (AGENT_CAPABILITY_REQUESTS=1). Handled by the loop: the turn ends on the request. */
export const REQUEST_CAPABILITY = {
    type: 'function',
    function: {
        name: 'request_capability',
        description:
            'Ask the team for something you lack and cannot finish without: network access to a host, a bigger step/time budget, a secret, an MCP tool server, approval for a risky action, permission to use a sensitive platform tool (kind action, when a tool answered needs_approval), or more memory/CPU. ' +
            'Use it only when you truly cannot finish otherwise, and ask for the minimum (few hosts, the smallest budget or resources that would do). ' +
            'It ends your turn: the platform will run the job again after a decision, with a note saying what was granted or refused. Do it EARLY, and do not ask for something you can work around.',
        parameters: {
            type: 'object',
            properties: {
                requests: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 4,
                    items: {
                        type: 'object',
                        properties: {
                            kind: { type: 'string', enum: ['web_host', 'budget', 'secret', 'tool', 'approval', 'resources', 'action'] },
                            hosts: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' }, description: 'web_host: bare hostnames (pypi.org), no scheme, path or port.' },
                            steps: { type: 'integer', minimum: 1, maximum: 200, description: 'budget: model steps wanted.' },
                            minutes: { type: 'integer', minimum: 1, maximum: 120, description: 'budget: minutes wanted.' },
                            name: { type: 'string', description: 'secret: the variable name, for example NPM_TOKEN.' },
                            server: { type: 'string', description: 'tool: the MCP server name.' },
                            action: { type: 'string', maxLength: 300, description: 'approval: what you want to do.' },
                            risk: { type: 'string', maxLength: 300, description: 'approval: what could go wrong.' },
                            tool: { type: 'string', description: 'action: the platform tool that answered needs_approval (ticket_create, knowledge_write...).' },
                            target: { type: 'string', maxLength: 200, description: 'action: what it is aimed at, as the needs_approval message says (github:acme/app, global).' },
                            memoryMb: { type: 'integer', minimum: 1, maximum: 8192, description: 'resources: memory in MB.' },
                            cpus: { type: 'integer', minimum: 1, maximum: 4, description: 'resources: CPU count.' },
                            reason: { type: 'string', maxLength: 300, description: 'One sentence: why the task needs it.' },
                        },
                        required: ['kind', 'reason'],
                    },
                },
            },
            required: ['requests'],
            additionalProperties: false,
        },
    },
};

/** Show something to the people following the session, without ending the turn (status, findings, a table, a checklist). */
export const PRESENT = {
    type: 'function',
    function: {
        name: 'present',
        description:
            'Show a card in the session for the people following your work: a plan you are about to follow, findings, a before/after table, a checklist with progress, key facts, links, or a small HTML illustration. ' +
            'It does not stop you: keep working after it. Use it for information that reads better structured than as a paragraph; do not repeat your normal messages in it, and use it sparingly (a few cards per task).',
        parameters: {
            type: 'object',
            properties: {
                title: { type: 'string' },
                tone: { type: 'string', enum: ['info', 'success', 'warning', 'danger'], description: 'Default info.' },
                body: { type: 'string', description: 'Markdown.' },
                facts: { type: 'array', maxItems: 20, items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'string' } }, required: ['label', 'value'] } },
                progress: { type: 'object', properties: { done: { type: 'integer' }, total: { type: 'integer' }, label: { type: 'string' } }, required: ['done', 'total'] },
                checklist: { type: 'array', maxItems: 40, items: { type: 'object', properties: { text: { type: 'string' }, done: { type: 'boolean' } }, required: ['text'] } },
                table: { type: 'object', properties: { columns: { type: 'array', items: { type: 'string' }, maxItems: 8 }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } }, maxItems: 50 } }, required: ['columns', 'rows'] },
                links: { type: 'array', maxItems: 10, items: { type: 'object', properties: { label: { type: 'string' }, url: { type: 'string' } }, required: ['url'] } },
                html: { type: 'string', description: 'One self-contained HTML document (inline CSS/JS, no network). Runs sandboxed.' },
            },
            additionalProperties: false,
        },
    },
};

const CONTEXT_KINDS = ['ticket', 'parent', 'similar', 'project', 'memory', 'activity', 'environments'];

/** Offered when the controller can fetch more context for the agent (the turn ends; the task runs again with it). */
export const REQUEST_CONTEXT = {
    type: 'function',
    function: {
        name: 'request_context',
        description:
            'Ask the platform for context you do not have: another ticket (by its reference, for example PROJ-12 or owner/name#7), the parent/epic ticket of this one, similar past tickets, or what this project lets you reach (repositories, linked platforms, rules). ' +
            'Use it when the task refers to something you cannot find in the checkout. The task then runs again with what was found added to its instructions, so ask for everything you need in ONE call, before changing anything.',
        parameters: {
            type: 'object',
            properties: {
                requests: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 5,
                    items: {
                        type: 'object',
                        properties: {
                            kind: { type: 'string', enum: CONTEXT_KINDS, description: 'ticket: another ticket (give ref). parent: the epic/parent of this ticket. similar: similar past tickets. project: what this project can reach and its rules. memory: what earlier runs learned (give ref as the search words). activity: what other agents are doing right now and what was said to you. environments: the environments the platform knows about (URLs, how to reach them, notes from earlier runs).' },
                            ref: { type: 'string', description: 'For kind ticket: the reference as people write it, with the platform id when it is not this one (for example "jira:PORTAL-12").' },
                            reason: { type: 'string', description: 'One sentence: why you need it.' },
                        },
                        required: ['kind'],
                    },
                },
            },
            required: ['requests'],
            additionalProperties: false,
        },
    },
};

/** The answer that asks for context: a short explanation people read, then the fenced block the controller parses. */
export function buildContextRequest(args) {
    const list = Array.isArray(args?.requests) ? args.requests : args?.kind ? [args] : [];
    const requests = [];
    for (const entry of list.slice(0, 5)) {
        const kind = typeof entry?.kind === 'string' ? entry.kind.trim() : '';
        if (!CONTEXT_KINDS.includes(kind)) continue;
        const ref = typeof entry.ref === 'string' ? entry.ref.trim().slice(0, 200) : '';
        if ((kind === 'ticket' || kind === 'memory') && !ref) continue;
        if (requests.some((existing) => existing.kind === kind && (existing.ref ?? '') === ref)) continue;
        requests.push({ kind, ...(ref ? { ref } : {}), reason: String(entry.reason ?? '').trim().slice(0, 300) });
    }
    if (!requests.length) return { count: 0, summary: '' };
    const lines = requests.map((request) => `- ${request.kind}${request.ref ? ` \`${request.ref}\`` : ''}${request.reason ? `: ${request.reason}` : ''}`);
    return { count: requests.length, summary: ['I need more context before I continue:', '', ...lines, '', '```agent-context', JSON.stringify({ requests }), '```'].join('\n') };
}

const tool = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });

/**
 * What the agent can do for the rest of the platform without ending its turn. Each one is only a message: the controller
 * validates it, applies its own limits and decides whether to act. `check` says whether the arguments are worth sending.
 */
export const SHARING_TOOLS = {
    post_comment: {
        group: 'comments',
        emit: 'comment',
        arg: 'comment',
        definition: tool(
            'post_comment',
            'Write an extra comment on the ticket for the people following it: a plan you want confirmed, a finding that deserves its own thread, a hand-off. Routine progress is already in the status comment, so do not repeat it. At most 5 per run; the same key edits the earlier comment. No diagrams or tables unless they make the comment clearer.',
            { key: { type: 'string', description: 'A short id (plan, finding, handoff). The same key edits that comment.' }, kind: { type: 'string', enum: ['progress', 'plan', 'finding', 'question', 'handoff', 'note'] }, title: { type: 'string' }, body: { type: 'string', description: 'Markdown.' } },
            ['body'],
        ),
        check: (args) => typeof args?.body === 'string' && args.body.trim().length > 0,
        done: 'Posted on the ticket. Continue with the task.',
    },
    remember: {
        group: 'shared',
        emit: 'remember',
        arg: 'note',
        definition: tool(
            'remember',
            'Save one lasting fact for FUTURE runs on this project: a convention, a decision and why it was made, a trap, a how-to. Only what a later agent could not learn from the code in a minute. At most 5 per run.',
            { kind: { type: 'string', enum: ['fact', 'decision', 'convention', 'pitfall', 'howto'] }, title: { type: 'string' }, body: { type: 'string' }, tags: { type: 'array', items: { type: 'string' }, maxItems: 6 }, scope: { type: 'string', enum: ['project', 'repository'], description: 'repository when it is only true of this code; project when it holds for everything tracked in this project.' } },
            ['title', 'body'],
        ),
        check: (args) => typeof args?.title === 'string' && args.title.trim() && typeof args?.body === 'string' && args.body.trim(),
        done: 'Saved for later runs. Continue with the task.',
    },
    declare_work: {
        group: 'shared',
        emit: 'claim',
        arg: 'claim',
        definition: tool(
            'declare_work',
            'Say which files or folders you are about to change, so other agents working in this repository keep clear of them. Call it once, after you have looked around and before you edit; call it again if the plan grows.',
            { paths: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Repository-relative files or folders, no wildcards.' }, intent: { type: 'string', description: 'One sentence: what you are changing.' } },
            ['paths'],
        ),
        check: (args) => Array.isArray(args?.paths) && args.paths.some((entry) => typeof entry === 'string' && entry.trim()),
        done: 'Recorded; other agents will see it. Continue with the task.',
    },
    message_agents: {
        group: 'shared',
        emit: 'message',
        arg: 'message',
        definition: tool(
            'message_agents',
            'Tell the other agents working in this project something they need (a file you are changing that touches their area, a decision they should follow, a question). `to` is a job id from the list of other agents, or "all". At most 5 per run; do not chat.',
            { to: { type: 'string', description: 'A job id, or "all".' }, kind: { type: 'string', enum: ['note', 'question', 'warning'] }, body: { type: 'string' } },
            ['body'],
        ),
        check: (args) => typeof args?.body === 'string' && args.body.trim().length > 0,
        done: 'Sent. Continue with the task.',
    },
};

/** The sharing tools this run is offered: comments follow the project's follow-up level, the rest every run. */
function sharingDefinitions({ canComment, canShare, emit }) {
    return Object.values(SHARING_TOOLS)
        .filter((entry) => ((entry.group === 'comments' && canComment) || (entry.group === 'shared' && canShare)) && typeof emit[entry.emit] === 'function')
        .map((entry) => entry.definition);
}


const ENVIRONMENT_KINDS = ['production', 'staging', 'preview', 'local', 'other'];
// Any short label is a valid kind (`qa-eu`, `customer-demo`); the five above are only suggestions.
const ENVIRONMENT_KIND_LABEL = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const ENVIRONMENT_NAME = /^[a-z0-9._-]{1,40}$/;
const MAX_ENVIRONMENT_NOTES = 600;
const MAX_NEED_CHARS = 300;

/** An http(s) URL without credentials, as written; null when it is anything else. */
function plainWebUrl(value) {
    if (typeof value !== 'string') return null;
    try {
        const url = new URL(value.trim());
        return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? value.trim().slice(0, 500) : null;
    } catch {
        return null;
    }
}

/**
 * The arguments of register_environment as the platform receives them, or `{error}` for the model. Notes are cut at
 * 600 characters; everything else that is wrong is refused so the model fixes it.
 */
export function normalizeEnvironment(args) {
    const input = args && typeof args === 'object' ? args : {};
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!ENVIRONMENT_NAME.test(name)) return { error: 'name must be 1-40 characters: lowercase letters, digits, dot, dash, underscore' };
    if (typeof input.kind !== 'string' || !ENVIRONMENT_KIND_LABEL.test(input.kind)) return { error: `kind must be a short lowercase label (letters, digits, dot, dash, underscore), for example ${ENVIRONMENT_KINDS.join(', ')}` };
    const baseUrl = plainWebUrl(input.base_url);
    if (!baseUrl) return { error: 'base_url must be an http(s) URL without user:pass@' };
    let apiUrl;
    if (input.api_url !== undefined && input.api_url !== null && input.api_url !== '') {
        apiUrl = plainWebUrl(input.api_url);
        if (!apiUrl) return { error: 'api_url must be an http(s) URL without user:pass@' };
    }
    if (typeof input.notes !== 'string' || !input.notes.trim()) return { error: 'notes is required: how to reach and authenticate, and conventions (never put secrets in it)' };
    return {
        environment: {
            name,
            kind: input.kind,
            base_url: baseUrl,
            ...(apiUrl ? { api_url: apiUrl } : {}),
            notes: input.notes.trim().slice(0, MAX_ENVIRONMENT_NOTES),
            verified: input.verified === true,
        },
    };
}

/** The arguments of request_environment, or `{error}`. */
export function normalizeEnvironmentRequest(args) {
    const need = typeof args?.need === 'string' ? args.need.trim().slice(0, MAX_NEED_CHARS) : '';
    if (!need) return { error: 'need is required: which environment you are missing (what kind, for what)' };
    return { request: { need, reason: typeof args?.reason === 'string' ? args.reason.trim().slice(0, MAX_NEED_CHARS) : '' } };
}

/**
 * Offered with the testing tools: tell the platform what was learned about an environment, or that one is missing. Like
 * the sharing tools they only send a message and never end the turn; the loop caps them per run.
 */
export const ENVIRONMENT_TOOLS = {
    register_environment: {
        emit: 'environment',
        max: 5,
        definition: tool(
            'register_environment',
            'Tell the platform about an environment you found or confirmed (its URL, how to reach and authenticate, conventions), so the team and later runs see it. Say verified=true only if you just reached it successfully. Never put secrets in the notes. At most 5 per run.',
            { name: { type: 'string', description: '1-40 characters: a-z, 0-9, dot, dash, underscore.' }, kind: { type: 'string', description: `A short lowercase label: ${ENVIRONMENT_KINDS.join(', ')}, or your own (qa-eu, customer-demo).` }, base_url: { type: 'string' }, api_url: { type: 'string' }, notes: { type: 'string', description: 'Up to 600 characters: how to reach/authenticate, conventions.' }, verified: { type: 'boolean', description: 'Did you just reach it successfully?' } },
            ['name', 'kind', 'base_url', 'notes', 'verified'],
        ),
        normalize: normalizeEnvironment,
        done: 'Noted, the platform will show it to the team. Continue with the task.',
    },
    request_environment: {
        emit: 'environmentRequest',
        max: 2,
        definition: tool(
            'request_environment',
            'Ask the team for an environment you need to test against but were not given (for example a staging URL). It does not stop you: carry on with what you can verify otherwise. At most 2 per run.',
            { need: { type: 'string', description: 'Up to 300 characters: what environment you need.' }, reason: { type: 'string', description: 'Up to 300 characters: why.' } },
            ['need', 'reason'],
        ),
        normalize: normalizeEnvironmentRequest,
        done: 'Noted, the platform will show it to the team. Continue with the task.',
    },
};

function environmentDefinitions({ canTestEnvironments, emit }) {
    return canTestEnvironments ? Object.values(ENVIRONMENT_TOOLS).filter((entry) => typeof emit[entry.emit] === 'function').map((entry) => entry.definition) : [];
}

/** What `present` was given, reduced to "is there anything to show"; the controller validates the card itself. */
export function hasPresentation(args) {
    return Boolean(args && typeof args === 'object' && ['title', 'body', 'facts', 'progress', 'checklist', 'table', 'links', 'html'].some((key) => args[key] !== undefined && args[key] !== null && args[key] !== ''));
}

const REPOSITORY_NAME = /^(?!\.+(?:\/|$))[A-Za-z0-9_.-]+(?:\/(?!\.+(?:\/|$))[A-Za-z0-9_.-]+)+$/;

/**
 * The answer that asks for repositories: a short explanation people read, then the one fenced block the controller parses
 * (the same path every provider uses). Invalid entries are dropped; `count` 0 means there is nothing to ask.
 */
export function buildAccessRequest(args) {
    const list = Array.isArray(args?.requests) ? args.requests : args?.repository ? [args] : [];
    const requests = [];
    for (const entry of list.slice(0, 5)) {
        const repository = typeof entry?.repository === 'string' ? entry.repository.trim() : '';
        if (!REPOSITORY_NAME.test(repository) || requests.some((existing) => existing.repository.toLowerCase() === repository.toLowerCase())) continue;
        const platform = typeof entry.platform === 'string' && /^[a-z][a-z0-9-]*$/.test(entry.platform.trim()) ? entry.platform.trim() : undefined;
        requests.push({ repository, ...(platform ? { platform } : {}), access: entry.access === 'write' ? 'write' : 'read', reason: String(entry.reason ?? '').trim().slice(0, 500) });
    }
    if (!requests.length) return { count: 0, summary: '' };
    const lines = requests.map((request) => `- \`${request.repository}\` (${request.access})${request.reason ? `: ${request.reason}` : ''}`);
    const summary = ['I need access to more repositories before I can continue:', '', ...lines, '', '```agent-access', JSON.stringify({ requests }), '```'].join('\n');
    return { count: requests.length, summary };
}

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const CAPABILITY_KINDS = ['web_host', 'budget', 'secret', 'tool', 'approval', 'resources', 'action'];
const boundedInt = (value, max) => (Number.isInteger(value) && value >= 1 && value <= max ? value : null);

/**
 * The answer that asks for capabilities: a plain explanation of what the agent is waiting for, then the one fenced block
 * the controller parses. Strict: any invalid request rejects the whole call (`error`), nothing is dropped silently.
 */
export function buildCapabilityRequest(args) {
    const list = args?.requests;
    if (!Array.isArray(list) || !list.length) return { count: 0, summary: '', error: 'give 1 to 4 requests' };
    if (list.length > 4) return { count: 0, summary: '', error: 'at most 4 requests' };
    const requests = [];
    const lines = [];
    for (const [index, entry] of list.entries()) {
        const where = `request ${index + 1}`;
        const fail = (message) => ({ count: 0, summary: '', error: `${where}: ${message}` });
        if (!entry || typeof entry !== 'object' || !CAPABILITY_KINDS.includes(entry.kind)) return fail(`kind must be one of ${CAPABILITY_KINDS.join(', ')}`);
        const reason = typeof entry.reason === 'string' ? entry.reason.trim() : '';
        if (!reason || reason.length > 300) return fail('reason is required, up to 300 characters');
        let request;
        let line;
        if (entry.kind === 'web_host') {
            const hosts = Array.isArray(entry.hosts) ? entry.hosts.map((host) => (typeof host === 'string' ? host.trim().toLowerCase() : '')) : [];
            if (!hosts.length || hosts.length > 8 || hosts.some((host) => !HOSTNAME.test(host))) return fail('hosts needs 1 to 8 bare hostnames (letters, digits, dots, dashes: no scheme, path or port)');
            request = { kind: 'web_host', hosts: [...new Set(hosts)], reason };
            line = `network access to ${request.hosts.map((host) => `\`${host}\``).join(', ')}`;
        } else if (entry.kind === 'budget') {
            const steps = entry.steps === undefined ? null : boundedInt(entry.steps, 200);
            const minutes = entry.minutes === undefined ? null : boundedInt(entry.minutes, 120);
            if ((entry.steps !== undefined && steps === null) || (entry.minutes !== undefined && minutes === null) || (steps === null && minutes === null)) return fail('budget needs steps (1-200) and/or minutes (1-120)');
            request = { kind: 'budget', ...(steps ? { steps } : {}), ...(minutes ? { minutes } : {}), reason };
            line = `a bigger budget (${[steps ? `${steps} steps` : '', minutes ? `${minutes} minutes` : ''].filter(Boolean).join(', ')})`;
        } else if (entry.kind === 'secret') {
            if (typeof entry.name !== 'string' || !/^[A-Z][A-Z0-9_]{1,63}$/.test(entry.name)) return fail('secret name must match ^[A-Z][A-Z0-9_]{1,63}$');
            request = { kind: 'secret', name: entry.name, reason };
            line = `the secret \`${entry.name}\``;
        } else if (entry.kind === 'tool') {
            if (typeof entry.server !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(entry.server)) return fail('tool server must match ^[A-Za-z0-9._-]{1,64}$');
            request = { kind: 'tool', server: entry.server, reason };
            line = `the tool server \`${entry.server}\``;
        } else if (entry.kind === 'approval') {
            const action = typeof entry.action === 'string' ? entry.action.trim() : '';
            const risk = typeof entry.risk === 'string' ? entry.risk.trim() : '';
            if (!action || action.length > 300) return fail('approval action is required, up to 300 characters');
            if (entry.risk !== undefined && (typeof entry.risk !== 'string' || risk.length > 300)) return fail('approval risk is up to 300 characters');
            request = { kind: 'approval', action, ...(risk ? { risk } : {}), reason };
            line = `approval to ${action}`;
        } else if (entry.kind === 'action') {
            const tool = typeof entry.tool === 'string' ? entry.tool.trim() : '';
            const target = typeof entry.target === 'string' ? entry.target.trim() : '';
            if (!/^[a-z][a-z0-9_]{1,63}$/.test(tool)) return fail('action needs the tool name, for example ticket_create');
            if (target.length > 200) return fail('action target is up to 200 characters');
            request = { kind: 'action', tool, ...(target ? { target } : {}), reason };
            line = `permission to use \`${tool}\`${target ? ` on \`${target}\`` : ''}`;
        } else {
            const memoryMb = entry.memoryMb === undefined ? null : boundedInt(entry.memoryMb, 8192);
            const cpus = entry.cpus === undefined ? null : boundedInt(entry.cpus, 4);
            if ((entry.memoryMb !== undefined && memoryMb === null) || (entry.cpus !== undefined && cpus === null) || (memoryMb === null && cpus === null)) return fail('resources needs memoryMb (up to 8192) and/or cpus (up to 4)');
            request = { kind: 'resources', ...(memoryMb ? { memoryMb } : {}), ...(cpus ? { cpus } : {}), reason };
            line = `more resources (${[memoryMb ? `${memoryMb} MB memory` : '', cpus ? `${cpus} CPUs` : ''].filter(Boolean).join(', ')})`;
        }
        requests.push(request);
        lines.push(`- ${line}: ${reason}`);
    }
    const summary = ['I cannot continue without the following, and I am waiting for a decision:', '', ...lines, '', '```agent-capability', JSON.stringify({ requests }), '```'].join('\n');
    return { count: requests.length, summary };
}

function parseArguments(raw) {
    try {
        return typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : (raw ?? {});
    } catch {
        return {};
    }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class ModelApiError extends Error {
    constructor(message, retryable = false) {
        super(message);
        this.retryable = retryable;
    }
}

function redact(text, secret) {
    const out = String(text ?? '');
    return secret ? out.split(secret).join('[redacted]') : out;
}

function scrub(text, secret) {
    return redact(text, secret).slice(0, 500);
}

/** Shortens `text` for the wire, marking the cut so the UI can show it. */
function clip(text, limit) {
    const value = String(text ?? '');
    return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/** Keeps the conversation inside a sane size: old tool outputs are replaced by a marker, newest are kept. */
export function compact(messages, maxChars = 300_000, keepRecent = 12) {
    const size = () => messages.reduce((sum, message) => sum + (typeof message.content === 'string' ? message.content.length : 0), 0);
    if (size() <= maxChars) return;
    const toolIndexes = messages.map((message, index) => (message.role === 'tool' ? index : -1)).filter((index) => index >= 0);
    for (const index of toolIndexes.slice(0, Math.max(0, toolIndexes.length - keepRecent))) {
        messages[index] = { ...messages[index], content: '[earlier tool output omitted to save space]' };
        if (size() <= maxChars) return;
    }
}

/** Every complete top-level JSON object in `text`, tolerating junk, SSE framing or concatenated documents. */
export function jsonObjects(text) {
    const out = [];
    let depth = 0;
    let start = -1;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index++) {
        const char = text[index];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (char === '"') { inString = true; continue; }
        if (char === '{') { if (depth === 0) start = index; depth++; continue; }
        if (char !== '}' || depth === 0) continue;
        depth--;
        if (depth === 0 && start >= 0) {
            try { out.push(JSON.parse(text.slice(start, index + 1))); } catch { /* an incomplete fragment: skip it */ }
            start = -1;
        }
    }
    return out;
}

/**
 * Reads a chat-completions answer. Some OpenAI-compatible servers (9router included) label the reply
 * `text/event-stream` but send one JSON document, or append a second document/usage frame after it;
 * `response.json()` then fails on the trailing bytes. Keep the last usable document instead.
 */
export function parseModelResponse(text) {
    const raw = String(text ?? '');
    try { return JSON.parse(raw); } catch { /* fall through to the tolerant reader */ }
    const objects = jsonObjects(raw);
    const answered = objects.filter((entry) => entry && Array.isArray(entry.choices)).pop();
    if (answered) return answered;
    const failed = objects.filter((entry) => entry?.error).pop();
    if (failed) throw new ModelApiError(`The model API answered with an error: ${JSON.stringify(failed.error).slice(0, 400)}`);
    throw new ModelApiError(`The model API answered with something that is not a chat completion: ${raw.slice(0, 200)}`, true);
}

/** Token counts from a chat-completions `usage` block (providers differ in naming); null when none were reported. */
export function normalizeUsage(usage) {
    if (!usage || typeof usage !== 'object') return null;
    const num = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.floor(Number(value)) : 0);
    const prompt = num(usage.prompt_tokens ?? usage.input_tokens);
    const completion = num(usage.completion_tokens ?? usage.output_tokens);
    const total = num(usage.total_tokens) || prompt + completion;
    return total || prompt || completion ? { prompt, completion, total } : null;
}

/** Turns a provider error into something an operator can act on (the model is chosen in Policies, not here). */
export function modelHint(status, text) {
    if (/(model is unavailable|no registered providers|model[_ ]not[_ ]found|unknown model|invalid model|does not exist)/i.test(text)) {
        return ' The API does not have this model: pick a different model in Policies (Integrations → Test connection lists the ones it offers).';
    }
    if (status === 401 || status === 403) return ' The API refused the key: check the API key in Integrations.';
    return '';
}

/**
 * "The little AI sets the setting": ask the model itself how much reasoning to show. Deliberately a single cheap
 * request with no tools; anything unexpected (garbage answer, network error) falls back to 'brief'.
 */
export async function chooseReflection({ prompt, model, baseUrl, apiKey, fetchImpl = fetch }) {
    try {
        const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
            body: JSON.stringify({
                model,
                messages: [
                    { role: 'system', content: 'You choose how much internal reasoning an autonomous coding agent should show. Answer with exactly one word: off, brief, or full.' },
                    { role: 'user', content: String(prompt ?? '').slice(0, 2000) },
                ],
                max_tokens: 4,
                temperature: 0,
                stream: false,
            }),
            signal: AbortSignal.timeout(20_000),
        });
        const text = await response.text();
        if (!response.ok) throw new ModelApiError(`The model API answered ${response.status}: ${scrub(text, apiKey)}`);
        const content = String(parseModelResponse(text)?.choices?.[0]?.message?.content ?? '').trim().toLowerCase();
        return content === 'off' || content === 'full' ? content : 'brief';
    } catch {
        return 'brief';
    }
}

async function complete({ baseUrl, apiKey, body, fetchImpl, signal, requestTimeoutMs, maxRetries = 3 }) {
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (signal?.aborted) throw new ModelApiError('cancelled');
        try {
            const timeout = AbortSignal.timeout(requestTimeoutMs);
            const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
                body: JSON.stringify(body),
                signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            });
            if (response.ok) return parseModelResponse(await response.text());
            const text = await response.text().catch(() => '');
            throw new ModelApiError(`The model API answered ${response.status} for model "${body.model}": ${scrub(text, apiKey)}${modelHint(response.status, text)}`, RETRYABLE.has(response.status));
        } catch (error) {
            // Network failures and timeouts are worth retrying; an HTTP refusal only when it is a transient status.
            lastError = error instanceof ModelApiError ? error : new ModelApiError(`Cannot reach the model API: ${scrub(error?.cause?.code ?? error?.message, apiKey)}`, true);
            if (!lastError.retryable) throw lastError;
        }
        if (attempt < maxRetries) await sleep(Math.min(8000, 500 * 2 ** attempt));
    }
    throw lastError;
}

/**
 * @param {object} options
 * @param {string} options.prompt   the task (built by the platform)
 * @param {string} options.model
 * @param {string} options.baseUrl  OpenAI-compatible base URL (ends with /v1)
 * @param {string} [options.apiKey]
 * @param {'off'|'brief'|'full'} [options.reflection]  how much model reasoning to stream (default 'brief')
 * @param {{tools: {definitions: object[], call: Function}, steps?: number} | null} [options.explore]  offers the `explore` tool: a read-only sub-loop over these tools. Never passed to the sub-loop itself or to advisor/verifier phases.
 * @param {{definitions: object[], call: (name: string, args: string) => Promise<{ok: boolean, output: string}>}} options.tools
 * @param {{usage?: (usage: {prompt: number, completion: number, total: number, requests: number}) => void, delta: (text: string) => void, reasoning?: (text: string) => void, toolStart: (id: string, name: string, input: string) => void, toolEnd: (id: string, ok: boolean, output: string) => void, questions?: (questions: string[]) => void}} options.emit
 */
export async function runAgent({ prompt, model, baseUrl, apiKey, tools, emit, reflection = 'brief', fetchImpl = fetch, maxSteps = 60, signal, requestTimeoutMs = 180_000, canRequestAccess = false, canRequestCapability = false, canRequestContext = false, canComment = false, canShare = false, canTestEnvironments = false, autonomous = false, maxRetries = 3, generation = {}, system = SYSTEM_PROMPT, explore = null }) {
    // Fully autonomous: nobody answers, so the agent is not offered the question tool at all.
    const definitions = [...tools.definitions, ...(autonomous ? [] : [REQUEST_INFORMATION]), ...(canRequestAccess ? [REQUEST_ACCESS] : []), ...(canRequestCapability ? [REQUEST_CAPABILITY] : []), ...(canRequestContext ? [REQUEST_CONTEXT] : []), ...(typeof emit.present === 'function' ? [PRESENT] : []), ...sharingDefinitions({ canComment, canShare, emit }), ...environmentDefinitions({ canTestEnvironments, emit }), ...(explore?.tools ? [EXPLORE] : [])];
    const environmentSent = {};
    const messages = [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
    ];
    // Tokens used so far in this turn, reported after every model call so the session shows them live.
    const used = { prompt: 0, completion: 0, total: 0, requests: 0 };
    for (let step = 1; step <= maxSteps; step++) {
        compact(messages);
        // The last step is a wrap-up: no tools, and the model is told it is out of steps, so a long job ends with a summary of
        // what was done and what is left instead of an error that throws the work away.
        const lastStep = step === maxSteps && maxSteps > 1;
        if (lastStep) {
            messages.push({
                role: 'user',
                content: 'You are out of steps. Do not call any more tools. Write your final summary now: what is done, what is not done and where you stopped, and anything a reviewer must check. Be honest that the work is unfinished.',
            });
        }
        const result = await complete({
            baseUrl,
            apiKey,
            fetchImpl,
            signal,
            requestTimeoutMs,
            maxRetries,
            body: { ...generationBody(generation), ...(lastStep ? { model, messages, stream: false } : { model, messages, tools: definitions, tool_choice: 'auto', stream: false }) },
        });
        const message = result?.choices?.[0]?.message;
        if (!message) throw new ModelApiError('The model API returned no message');
        used.requests += 1;
        const usage = normalizeUsage(result?.usage);
        if (usage) {
            used.prompt += usage.prompt;
            used.completion += usage.completion;
            used.total += usage.total;
            if (typeof emit.usage === 'function') emit.usage({ ...used });
        }

        const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content
            : typeof message.reasoning === 'string' ? message.reasoning : '';
        if (reasoning && reflection !== 'off' && typeof emit.reasoning === 'function') {
            emit.reasoning(reflection === 'full' ? redact(reasoning, apiKey).slice(0, 4000) : clip(redact(reasoning, apiKey), 800));
        }

        const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
        if (!calls.length) {
            const text = typeof message.content === 'string' ? message.content.trim() : '';
            if (!text) throw new ModelApiError('The model finished without an answer');
            const summary = lastStep ? `> Ran out of its step budget (${maxSteps} steps): this is the state it stopped in.\n\n${text}` : text;
            emit.delta(summary);
            return { summary, steps: step, ...(lastStep ? { budgetExhausted: true } : {}) };
        }
        // Asked for tools on the wrap-up turn: they are not run, and the run ends as it always did.
        if (lastStep) break;

        messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: calls });
        for (const call of calls) {
            const id = String(call.id ?? `call-${step}`);
            const name = String(call.function?.name ?? '');
            emit.toolStart(id, name, clip(redact(call.function?.arguments, apiKey), 2000));
            if (name === 'request_access' && canRequestAccess) {
                const { count, summary } = buildAccessRequest(parseArguments(call.function?.arguments));
                if (!count) {
                    const problem = 'ERROR: give at least one request with a repository like owner/name, an access (read or write) and a reason';
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                // The turn ends on the request: the controller parks the job (or a platform link approves it) and runs it again.
                emit.toolEnd(id, true, `Asked for access to ${count} repositor${count === 1 ? 'y' : 'ies'}.`);
                emit.delta(summary);
                return { summary, steps: step };
            }
            if (name === 'request_capability' && canRequestCapability) {
                const { count, summary, error } = buildCapabilityRequest(parseArguments(call.function?.arguments));
                if (!count) {
                    const problem = `ERROR: ${error ?? 'invalid request'}. Allowed kinds: web_host (hosts), budget (steps and/or minutes), secret (name), tool (server), approval (action, risk), resources (memoryMb and/or cpus), action (tool, target); each with a reason`;
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                // The turn ends on the request: the controller decides (or a person does) and runs the job again with a note.
                emit.toolEnd(id, true, `Asked for ${count} capabilit${count === 1 ? 'y' : 'ies'}.`);
                emit.delta(summary);
                return { summary, steps: step };
            }
            if (name === 'request_context' && canRequestContext) {
                const { count, summary } = buildContextRequest(parseArguments(call.function?.arguments));
                if (!count) {
                    const problem = 'ERROR: give at least one request (kind ticket with a ref, parent, similar or project)';
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                // The turn ends on the request: the controller fetches what it may and runs the task again with it.
                emit.toolEnd(id, true, `Asked for ${count} piece${count === 1 ? '' : 's'} of context.`);
                emit.delta(summary);
                return { summary, steps: step };
            }
            const sharing = SHARING_TOOLS[name];
            if (sharing && ((sharing.group === 'comments' && canComment) || (sharing.group === 'shared' && canShare)) && typeof emit[sharing.emit] === 'function') {
                const args = parseArguments(call.function?.arguments);
                if (!sharing.check(args)) {
                    const problem = `ERROR: ${name} needs ${sharing.definition.function.parameters.required.join(' and ')}`;
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                emit[sharing.emit](args);
                emit.toolEnd(id, true, 'Sent.');
                messages.push({ role: 'tool', tool_call_id: id, content: sharing.done });
                continue;
            }
            const environmentTool = ENVIRONMENT_TOOLS[name];
            if (environmentTool && canTestEnvironments && typeof emit[environmentTool.emit] === 'function') {
                const normalized = environmentTool.normalize(parseArguments(call.function?.arguments));
                const problem = normalized.error ? `ERROR: ${normalized.error}` : (environmentSent[name] ?? 0) >= environmentTool.max ? `ERROR: at most ${environmentTool.max} ${name} calls per run; carry on with the task` : '';
                if (problem) {
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                environmentSent[name] = (environmentSent[name] ?? 0) + 1;
                emit[environmentTool.emit](normalized.environment ?? normalized.request);
                emit.toolEnd(id, true, 'Sent.');
                messages.push({ role: 'tool', tool_call_id: id, content: environmentTool.done });
                continue;
            }
            if (name === 'present' && typeof emit.present === 'function') {
                const card = parseArguments(call.function?.arguments);
                if (!hasPresentation(card)) {
                    const problem = 'ERROR: give at least a title, body, facts, progress, checklist, table, links or html';
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                emit.present(card);
                emit.toolEnd(id, true, 'Shown in the session.');
                messages.push({ role: 'tool', tool_call_id: id, content: 'Shown to the people following the session. Continue with the task.' });
                continue;
            }
            if (name === 'request_information' && autonomous) {
                const problem = 'ERROR: nobody can answer during this run. Decide with the most reasonable, least risky assumption, continue, and list your assumptions in the final summary.';
                emit.toolEnd(id, false, problem);
                messages.push({ role: 'tool', tool_call_id: id, content: problem });
                continue;
            }
            if (name === 'request_information') {
                const { questions, form } = buildAsk(parseArguments(call.function?.arguments));
                if (!questions.length) {
                    const problem = 'ERROR: give at least one non-empty question (questions, or steps with questions)';
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                // The loop answers for the requester: no dispatcher, no final text, the turn ends on the questions.
                emit.toolEnd(id, true, 'Asked the requester for information.');
                if (typeof emit.questions === 'function') emit.questions(questions, form);
                return { summary: '', steps: step, questions, form };
            }
            if (name === 'explore' && explore?.tools) {
                const question = String(parseArguments(call.function?.arguments).question ?? '').trim();
                if (!question) {
                    const problem = 'ERROR: give a question to investigate';
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                let outcome;
                let subUsed = { prompt: 0, completion: 0, total: 0, requests: 0 };
                try {
                    const sub = await runAgent({
                        prompt: question.slice(0, 4000),
                        model, baseUrl, apiKey, fetchImpl, signal, requestTimeoutMs, maxRetries, generation,
                        system: EXPLORE_SYSTEM,
                        tools: explore.tools,
                        reflection: 'off',
                        autonomous: true,
                        // No `explore` here: the explorer cannot start explorers.
                        maxSteps: Math.max(3, explore.steps ?? DEFAULT_EXPLORE_STEPS),
                        emit: {
                            delta() {},
                            toolStart() {},
                            toolEnd() {},
                            usage: (u) => { subUsed = u; if (typeof emit.usage === 'function') emit.usage({ prompt: used.prompt + u.prompt, completion: used.completion + u.completion, total: used.total + u.total, requests: used.requests + u.requests }); },
                        },
                    });
                    outcome = { ok: true, output: clip(redact(sub.summary, apiKey), EXPLORE_MAX_ANSWER) };
                } catch (error) {
                    if (signal?.aborted) throw error;
                    outcome = { ok: false, output: `The explorer could not finish: ${clip(String(error?.message ?? error), 300)}` };
                }
                for (const key of Object.keys(used)) used[key] += subUsed[key] ?? 0;
                emit.toolEnd(id, outcome.ok, outcome.output);
                messages.push({ role: 'tool', tool_call_id: id, content: outcome.ok ? outcome.output : `ERROR: ${outcome.output}` });
                continue;
            }
            const outcome = await tools.call(name, call.function?.arguments);
            // A tool may ask for a card to be shown (the plan); the controller validates it like any other.
            if (outcome.ok && outcome.card && typeof emit.present === 'function') emit.present(outcome.card);
            emit.toolEnd(id, outcome.ok, clip(redact(outcome.output, apiKey), 4000));
            messages.push({ role: 'tool', tool_call_id: id, content: outcome.ok ? outcome.output : `ERROR: ${outcome.output}` });
        }
    }
    throw new ModelApiError(`The agent used all ${maxSteps} steps without finishing`);
}
