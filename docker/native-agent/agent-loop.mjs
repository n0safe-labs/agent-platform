// The native agent loop: drive any OpenAI-compatible chat-completions endpoint with function calling until the
// model answers without asking for a tool. Provider-agnostic on purpose (9router, LiteLLM, vLLM, Ollama, OpenAI...).
import { createHash } from 'node:crypto';
import { changedFilesSection } from './changes.mjs';
import { DEFAULT_CONTEXT_BUDGET_TOKENS, PROGRESS_SYSTEM, applySummary, estimateTokens, mechanicalDigest, oldestSpan, progressNote, renderTranscript, spanSources, stubOldToolResults, structuredSpan, mergeStructure } from './context.mjs';
import { accountContext, budgetCard, chooseCompaction, pruningPreview } from './budget.mjs';
import { CRITIC_SYSTEM, buildCritiquePrompt, collectDiff, critiqueCard, critiqueRepair, parseCritique, readCritiqueMode, shouldCritique } from './critique.mjs';
import { confirmationNote, previewCard, previewToolCall, readDryRunMode } from './dry-run.mjs';
import { PLAN_WRITE, normalizePlanGraph, planAck, planCard } from './plan-graph.mjs';
import { StuckDetector, budgetNote } from './guards.mjs';
import { CheckpointStore, buildCheckpoint, prepareResume } from './checkpoints.mjs';
import { PhaseBudget, StopController } from './lifecycle.mjs';
import { createRepoMapCache, repoMapFingerprint } from './repo-map-cache.mjs';
import { READ_TOOLS, callToolWithPolicy, readToolRetryConfig } from './retry-policy.mjs';
import { AssumptionLedger, QuestionBudget, RECORD_ASSUMPTION, buildAssumption, createContractStop, renderContractRemaining, renderContractRepair, renderTaskContract, resolveTaskContract } from './task-contract.mjs';
import { renderTargetedChecks, runTargetedChecks } from './test-checks.mjs';
import { checkLoopDecision, failedChecks, renderRemainingChecks, renderTestFixPrompt } from './test-fix.mjs';
import { describeRepairs, repairToolArguments } from './tool-args.mjs';
import { compactToolOutput, readToolOutputBudget } from './tool-summary.mjs';
import { FailureMemory, readFailureMemory } from './failure-memory.mjs';
import { CostAwareModelChooser, budgetPressure, readCostPolicy } from './cost-policy.mjs';
import { ToolBudgetTracker, readToolBudgets, refusalText } from './tool-budgets.mjs';
import { buildFileIndex, rankChunks, readRetrievalConfig, retrievalCard, retrievalSection, selectWithinBudget } from './retrieval.mjs';
import { REQUEST_HELP, helpCard, helpPayload, helpResult, parseHelp, readHelpLimit } from './escalation.mjs';
import { RESTORE_FILES, restoreAck, snapshotStoreFor } from './edit-snapshots.mjs';
import { CommandOutputHistory, diffNote } from './output-history.mjs';
import { ModelFallbackChain, readModelFallback } from './model-fallback.mjs';
import { createRuntimeFeatures } from './runtime-report.mjs';
import { ToolPolicy } from './tool-policy.mjs';
import { steeringNote } from './steering.mjs';
import { canonicalToolName } from './tool-styles.mjs';
import { WRITE_TOOLS } from './tools.mjs';
import { gitDiffStat, renderChangeSummary } from './turn-summary.mjs';
import { hooksFor } from './harness-policy.mjs';
import { renderHookReport, runHooks } from './harness-hooks.mjs';
import { alreadyRepaired, remainingProblem, repairMessage, validateOutput } from './output-guard.mjs';

const DEFAULT_SYSTEM_PROMPT = `You are an autonomous software engineering agent working inside a git checkout at /workspace.
Work like a careful engineer: read the code, make the smallest correct change, run the project's tests or linters when they exist, and fix what you break.
Rules:
- Use the tools to inspect and change files. Never invent file contents.
- Do not run git commit, git push or anything that changes git history or remotes; the platform collects your changes from the working tree.
- Never read, print or write secrets. Never attempt to reach services other than what the task needs.
- If the request is ambiguous or lacks information only the requester has, call request_information instead of guessing: a few precise questions, as a form when it helps (choices, scales, confirmations, steps, a short HTML explanation beside a question).
- Decide from the repository before asking. When a wrong guess would waste the run and only a person has the answer, call request_help with ONE concise question (and what you would assume without it) instead of guessing.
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
export const SYSTEM_PROMPT = (process.env.AGENT_SYSTEM_PROMPT || '').trim() || DEFAULT_SYSTEM_PROMPT;

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);
const MAX_RETRY_AFTER_MS = 60_000;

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
        maxRetries: int('AGENT_MODEL_RETRIES', 0, 6) ?? 3,
        generation: {
            ...(Number.isFinite(temperature) ? { temperature: Math.min(2, Math.max(0, temperature)) } : {}),
            ...(int('AGENT_MAX_OUTPUT_TOKENS', 256, 200_000) !== undefined ? { maxTokens: int('AGENT_MAX_OUTPUT_TOKENS', 256, 200_000) } : {}),
            ...(effort ? { reasoningEffort: effort } : {}),
        },
    };
}

/** The request-body fields for the generation settings (OpenAI-compatible names). */
export function generationBody({ temperature, maxTokens, reasoningEffort, seed } = {}) {
    return {
        ...(temperature !== undefined ? { temperature } : {}),
        ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        ...(seed !== undefined ? { seed } : {}),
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
    report_to_parent: {
        group: 'shared',
        emit: 'parent',
        arg: 'message',
        requiresParent: true,
        definition: tool(
            'report_to_parent',
            'Send a short progress note, a finding, a warning or a question to the job that started you. It appears in the parent session immediately, and the parent reads it the next time it runs. Use it when the parent needs to know before you finish; do not repeat your final answer here.',
            { kind: { type: 'string', enum: ['note', 'question', 'warning'] }, body: { type: 'string', description: 'One or two sentences.' } },
            ['body'],
        ),
        check: (args) => typeof args?.body === 'string' && args.body.trim().length > 0,
        done: 'The parent has been told. Continue with the task.',
    },
};

/** The sharing tools this run is offered: comments follow the project's follow-up level, the rest every run. */
function sharingDefinitions({ canComment, canShare, canReportParent, emit }) {
    return Object.values(SHARING_TOOLS)
        .filter((entry) => ((entry.group === 'comments' && canComment) || (entry.group === 'shared' && canShare)) && (!entry.requiresParent || canReportParent) && typeof emit[entry.emit] === 'function')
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

/** The arguments of a tool call as the model sent them: { args } or { error } the model can act on. */
export function checkArguments(raw, name = 'the tool') {
    if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) return { args: {} };
    let value = raw;
    if (typeof raw === 'string') {
        try {
            value = JSON.parse(raw);
        } catch (error) {
            return { error: `ERROR: the arguments of ${name} are not valid JSON (${String(error?.message ?? 'parse error').slice(0, 120)}). Send ONE complete JSON object with the documented fields; if the content is long, send less of it per call.` };
        }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: `ERROR: the arguments of ${name} must be a JSON object, not ${Array.isArray(value) ? 'a list' : typeof value}.` };
    return { args: value };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class ModelApiError extends Error {
    constructor(message, retryable = false, retryAfterMs = undefined) {
        super(message);
        this.retryable = retryable;
        this.retryAfterMs = retryAfterMs;
    }
}

/** Retry-After as milliseconds: delta-seconds or an HTTP date; undefined when absent or unusable. */
export function parseRetryAfter(value, now = Date.now()) {
    const text = String(value ?? '').trim();
    if (!text) return undefined;
    if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
    const date = Date.parse(text);
    return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/** Exponential backoff with jitter (half to full of 500ms * 2^attempt, at most 8s); a server's Retry-After wins when longer, capped at 60s. */
export function retryDelayMs(attempt, retryAfterMs, random = Math.random) {
    const base = Math.min(8000, 500 * 2 ** attempt);
    const jittered = Math.round(base / 2 + random() * (base / 2));
    return retryAfterMs === undefined ? jittered : Math.max(jittered, Math.min(MAX_RETRY_AFTER_MS, retryAfterMs));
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

async function complete({ baseUrl, apiKey, body, fetchImpl, signal, requestTimeoutMs, maxRetries = 3, sleepImpl = sleep }) {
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
            throw new ModelApiError(`The model API answered ${response.status} for model "${body.model}": ${scrub(text, apiKey)}${modelHint(response.status, text)}`, RETRYABLE.has(response.status), parseRetryAfter(response.headers?.get?.('retry-after')));
        } catch (error) {
            // Network failures and timeouts are worth retrying; an HTTP refusal only when it is a transient status.
            lastError = error instanceof ModelApiError ? error : new ModelApiError(`Cannot reach the model API: ${scrub(error?.cause?.code ?? error?.message, apiKey)}`, true);
            if (!lastError.retryable) throw lastError;
        }
        if (attempt < maxRetries) await sleepImpl(retryDelayMs(attempt, lastError.retryAfterMs));
    }
    throw lastError;
}

/**
 * The same tools always leave in the same order, whatever the merge order was: a stable prefix is what prompt caches
 * key on. Names are unique in practice; ties keep their relative order.
 */
export function stableDefinitions(definitions) {
    return [...definitions].sort((left, right) => String(left?.function?.name ?? '').localeCompare(String(right?.function?.name ?? '')));
}

/**
 * Optional cache-friendly layout: the system prompt carries a cache breakpoint (providers that support prompt caching,
 * usually through a gateway), and the rest of the order is untouched. Nothing else is reordered or rewritten.
 */
export function cacheFriendlyMessages(messages, enabled = false) {
    if (!enabled || messages[0]?.role !== 'system' || messages[0].cache_control) return messages;
    messages[0] = { ...messages[0], cache_control: { type: 'ephemeral' } };
    return messages;
}

// Read/search calls that do not touch the repo are safe to run together; results are still consumed in call order.
const PARALLEL_SAFE = new Set(['read_file', 'read_many_files', 'list_files', 'search', 'find_files', 'outline', 'repo_map', 'find_symbol', 'find_references', 'project_commands', 'project_guidelines', 'git_status', 'git_diff', 'git_log', 'git_show', 'git_blame', 'diff_summary']);
const PARALLEL_LIMIT = 4;

/** Runs at most `limit` promises at once, preserving no result order (the caller maps results by index). */
async function mapLimit(items, limit, worker) {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor++;
            await worker(items[index], index);
        }
    });
    await Promise.all(workers);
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
export async function runAgent({ prompt, model, baseUrl, apiKey, tools, emit, reflection = 'brief', fetchImpl = fetch, maxSteps = 200, signal, requestTimeoutMs = 180_000, canRequestAccess = false, canRequestCapability = false, canRequestContext = false, canComment = false, canShare = false, canReportParent = false, canTestEnvironments = false, autonomous = false, maxRetries = 3, generation = {}, system = SYSTEM_PROMPT, explore = null, contextBudgetTokens = DEFAULT_CONTEXT_BUDGET_TOKENS, selfCheck = true, changedFiles = null, sleepImpl = sleep, checkpointDir = null, resume = false, deterministic = false, cassette = null, clock = null, seed = 42, toolRetry = null, recovery = null, stop = null, budgets = null, steering = null, cacheLayout = false, parallelTools = true, contract = null, workspaceRoot = process.env.AGENT_WORKSPACE || process.cwd(), toolPolicy = null, questionBudget = 3, recordAssumptions = true, targetedChecks = true, perTurnSummary = true, harness = null, critique = null, dryRun = null, recordPlan = true, toolArgRepair = true, toolOutputBudget = null, failureMemory = null, costPolicy = null, toolBudgets = null, retrieval = null, outputHistory = null, modelFallback = null, editSnapshots = null, escalation = null }) {
    // The task contract is optional. When supplied (explicitly or as an agent-contract fence in the prompt) an empty or
    // unusable one rejects the run; a valid one is rendered into the user prompt and its structured checks become the
    // success contract the loop evaluates at safe boundaries.
    const taskContract = resolveTaskContract({ prompt, contract });
    const promptWithContract = taskContract ? `${prompt}\n\n${renderTaskContract(taskContract)}` : prompt;
    const contractStop = taskContract ? createContractStop(taskContract, { root: workspaceRoot }) : null;
    const policy = toolPolicy ? (toolPolicy instanceof ToolPolicy ? toolPolicy : new ToolPolicy(toolPolicy)) : null;
    const approvalRules = harness?.approvalRules ?? [];
    const outputContract = harness?.outputContract ?? null;
    const hookConfig = harness?.hooks ?? [];
    const approvalFor = (tool) => {
        let mode = 'none';
        for (const rule of approvalRules) {
            if (rule.mode === 'none') continue;
            const pattern = String(rule.tool ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*');
            try {
                if (new RegExp(`^${pattern}$`).test(tool) && (rule.mode === 'before' || mode !== 'before')) mode = rule.mode;
            } catch { /* an invalid pattern never grants approval */ }
        }
        return mode;
    };
    const assumptions = new AssumptionLedger();
    // Opt-in platform passes. Defaults come from the environment the worker was started with; explicit options win.
    const critiqueMode = critique ?? readCritiqueMode();
    const dryRunMode = dryRun ?? readDryRunMode();
    // Per-run guards and helpers. Each reads its own environment default; an explicit option wins, `false` turns it off.
    const toolBudget = toolBudgets instanceof ToolBudgetTracker ? toolBudgets : new ToolBudgetTracker(toolBudgets === false ? { enabled: false } : toolBudgets ?? readToolBudgets());
    const retrievalConfig = retrieval === false ? { tokens: 0 } : retrieval ?? readRetrievalConfig();
    const commandHistory = outputHistory ?? new CommandOutputHistory();
    const fallbackChain = modelFallback instanceof ModelFallbackChain
        ? modelFallback
        : modelFallback === false
          ? null
          : (() => {
                const config = modelFallback ?? readModelFallback();
                return config?.enabled && config.fallbacks?.length ? new ModelFallbackChain(config) : null;
            })();
    const snapshotStore = editSnapshots === false ? null : editSnapshots ?? snapshotStoreFor(workspaceRoot);
    // Restoring only makes sense where this run can write: the read-only explorer sub-loop never sees the tool.
    const canRestore = Boolean(snapshotStore && (tools.names ?? []).some((name) => WRITE_TOOLS.includes(canonicalToolName(name))));
    const helpLimit = escalation === false ? 0 : readHelpLimit();
    let helpsUsed = 0;
    const canEscalate = !autonomous && helpLimit > 0 && typeof emit.present === 'function' && (typeof emit.needsHelp === 'function' || typeof emit.questions === 'function');
    const present = (card) => { if (card && typeof emit.present === 'function') emit.present(card); };
    let latestPlan = null;
    let critiqueDone = false;
    const questionConfig = questionBudget && typeof questionBudget === 'object' ? questionBudget : { limit: Number(questionBudget) };
    const questionAllowance = new QuestionBudget({ limit: Number.isFinite(Number(questionConfig.limit)) ? Number(questionConfig.limit) : 3, used: questionConfig.used });
    // Fully autonomous: nobody answers, so the agent is not offered the question tool at all.
    const definitions = stableDefinitions([...tools.definitions, ...(recordPlan ? [PLAN_WRITE] : []), ...(recordAssumptions ? [RECORD_ASSUMPTION] : []), ...(autonomous ? [] : [REQUEST_INFORMATION]), ...(canEscalate ? [REQUEST_HELP] : []), ...(canRestore ? [RESTORE_FILES] : []), ...(canRequestAccess ? [REQUEST_ACCESS] : []), ...(canRequestCapability ? [REQUEST_CAPABILITY] : []), ...(canRequestContext ? [REQUEST_CONTEXT] : []), ...(typeof emit.present === 'function' ? [PRESENT] : []), ...sharingDefinitions({ canComment, canShare, canReportParent, emit }), ...environmentDefinitions({ canTestEnvironments, emit }), ...(explore?.tools ? [EXPLORE] : [])]);
    const environmentSent = {};
    let messages = [
        { role: 'system', content: system },
        { role: 'user', content: promptWithContract },
    ];
    // Tokens used so far in this turn, reported after every model call so the session shows them live.
    const used = { prompt: 0, completion: 0, total: 0, requests: 0 };
    const notice = (payload) => { if (typeof emit.notice === 'function') emit.notice(payload); };
    const now = typeof clock === 'function' ? clock : deterministic ? () => Date.parse('2024-01-01T00:00:00.000Z') : Date.now;
    // Deterministic runs freeze the clock, temperature and seed; providers that do not support a field ignore it.
    const ask = async (body, provider = null) => {
        const withProvider = provider ? { ...body, model: provider.model } : body;
        const wire = deterministic ? { ...withProvider, temperature: 0, seed } : withProvider;
        if (cassette) {
            const replayed = cassette.replayModel(wire);
            if (replayed) return replayed;
        }
        const result = await complete({ baseUrl: provider?.baseUrl || baseUrl, apiKey: provider?.apiKey || apiKey, fetchImpl, signal, requestTimeoutMs, maxRetries, sleepImpl, body: wire });
        if (cassette) await cassette.recordModel(wire, result);
        return result;
    };
    // Repository retrieval: BM25 over the checkout seeds the task with a bounded, citable selection. A cassette replays
    // exact request bodies, so it is skipped there (a recording must not change because of a local index).
    let retrievalState = null;
    if (retrievalConfig?.tokens > 0 && !cassette) {
        try {
            const index = await buildFileIndex(workspaceRoot, { maxFiles: retrievalConfig.maxFiles, chunkLines: retrievalConfig.chunkLines, overlap: retrievalConfig.overlap });
            const selection = selectWithinBudget(rankChunks(index, prompt, { topK: retrievalConfig.topK }), retrievalConfig.tokens);
            if (selection.hits.length) {
                messages[1] = { ...messages[1], content: `${messages[1].content}\n\n${retrievalSection(prompt, selection.hits)}` };
                retrievalState = { tokens: selection.tokens, budgetTokens: retrievalConfig.tokens, dropped: selection.dropped, citations: selection.hits.map((hit) => `${hit.path}:${hit.startLine}-${hit.endLine}`) };
                present(retrievalCard({ query: prompt, hits: selection.hits, tokens: selection.tokens, budgetTokens: retrievalConfig.tokens, dropped: selection.dropped, files: index.n }));
            }
        } catch { /* retrieval is extra context, never a reason to fail a run */ }
    }
    const countUsage = (result) => {
        used.requests += 1;
        const usage = normalizeUsage(result?.usage);
        if (usage) {
            used.prompt += usage.prompt;
            used.completion += usage.completion;
            used.total += usage.total;
            if (typeof emit.usage === 'function') emit.usage({ ...used });
        }
    };
    const stuck = new StuckDetector();
    const pending = [];
    const readCache = new Map();
    const changed = new Set();
    const decisions = [];
    const carriedSources = { tools: new Set(), references: new Set() };
    const carriedStructure = { decisions: [], files: [], errors: [] };
    const repoMaps = createRepoMapCache();
    let mapFingerprint = null;
    let mapFingerprintWrites = -1;
    let contractRepaired = false;
    let changeSummaryMessage = null;
    let lastSummaryChangeCalls = -1;
    const retryConfig = toolRetry ?? readToolRetryConfig();
    // Runtime safeguards: argument repair, output summarisation, cost-aware model choice and failure memory. Each reads
    // its own environment default, so a run gets them without the controller having to pass anything.
    const runtimeFeatures = createRuntimeFeatures();
    const outputBudget = toolOutputBudget ?? readToolOutputBudget();
    // `targetedChecks` may be a function (an injected check runner, useful in tests and for hosts that run checks
    // differently); anything else keeps the platform's own discovery.
    const checkRunner = typeof targetedChecks === 'function' ? targetedChecks : targetedChecks ? (state) => runTargetedChecks(state) : null;
    const failureWarnings = new FailureMemory(Array.isArray(failureMemory) ? failureMemory : readFailureMemory());
    const costConfig = costPolicy ?? readCostPolicy();
    const modelChooser = new CostAwareModelChooser(costConfig.enabled ? costConfig : null);
    let lastRuntimeCard = '';
    const showRuntimeFeatures = () => {
        const card = runtimeFeatures.card();
        if (!card) return;
        const signature = JSON.stringify(runtimeFeatures.snapshot());
        if (signature === lastRuntimeCard) return;
        lastRuntimeCard = signature;
        present(card);
    };
    const recordRuntimeFeature = (kind, value, step = null) => {
        runtimeFeatures.record(kind, { ...value, step });
        showRuntimeFeatures();
    };
    const success = (value) => value === true || value?.satisfied === true;
    const stopInput = contractStop
        ? {
            ...(stop ?? {}),
            successContract: stop?.successContract
                ? async (state) => success(await stop.successContract(state)) || success(await contractStop(state))
                : contractStop,
        }
        : stop;
    const stopController = stopInput ? new StopController({ ...stopInput, clock: now }) : null;
    const phaseBudget = budgets ? new PhaseBudget(budgets) : null;
    const checkpoint = checkpointDir ? new CheckpointStore(checkpointDir, { secrets: [apiKey].filter(Boolean), now }) : null;
    let changeCalls = 0;
    let ranCommand = false;
    let selfChecked = false;
    let checksRepairUsed = false;
    let checksReported = false;
    let remainingChecks = '';
    let lastTodos = null;
    let summarisedAt = -1;
    let currentPhase = null;
    const phaseModel = () => (harness?.phaseModels && currentPhase ? harness.phaseModels[currentPhase] : null);
    let recoveryLeft = recovery ? Math.max(1, recovery.attempts ?? 2) : 0;
    let planningExpected = false;
    // The provider the run is on: null is the configured one, set after a model fallback.
    let activeProvider = null;
    const elapsed = () => now() - (stopController?.startedAt ?? now());

    // Resume only from a validated snapshot; a dangling tool-call message means that step is asked again.
    let startStep = 1;
    if (checkpoint && resume) {
        let restored = null;
        try { restored = prepareResume(await checkpoint.load()); } catch { restored = null; }
        if (restored) {
            messages = restored.messages;
            startStep = Math.min(maxSteps, restored.restart ? restored.step : restored.step + 1);
            Object.assign(used, restored.used);
            for (const path of restored.changed) changed.add(path);
            decisions.push(...restored.decisions);
            notice({ kind: 'resumed', step: startStep, restart: Boolean(restored.restart), changed: restored.changed.length });
        }
    }

    const changedSection = async () => {
        if (typeof changedFiles !== 'function') return '';
        try { return changedFilesSection(await changedFiles()); } catch { return ''; }
    };
    // One working-tree note per turn, replaced in place instead of appended again: changed files plus `git diff --stat`,
    // refreshed only when the agent wrote something (or at the first step, for a tree that was already dirty).
    const refreshChangeSummary = async () => {
        if (!perTurnSummary || typeof changedFiles !== 'function') return;
        let entries = [];
        try { entries = await changedFiles(); } catch { return; }
        if (!Array.isArray(entries) || !entries.length) return;
        const content = renderChangeSummary({ entries, stat: await gitDiffStat(workspaceRoot) });
        if (!content) return;
        if (changeSummaryMessage && messages.includes(changeSummaryMessage)) changeSummaryMessage.content = content;
        else {
            changeSummaryMessage = { role: 'user', content };
            messages.push(changeSummaryMessage);
        }
    };
    // The contract status after the pre-final evaluation, so the final answer states what a person still has to check.
    const contractRemaining = () => {
        const status = contractStop?.status?.();
        return status && status.results.some((entry) => entry.status !== 'passed') ? renderContractRemaining(status) : '';
    };
    // Everything the platform appends to the model's answer, in a stable order. Empty sections are empty strings, so a
    // plain run's output is byte-for-byte what it always was.
    const platformSections = async () => `${assumptions.section()}${policy?.section() ?? ''}${contractStop?.section() ?? ''}${await changedSection()}`;
    /** The guards that leave a trace in this run, for the job result and its telemetry. */
    const featureSummary = () => ({
        ...(retrievalState ? { retrieval: retrievalState } : {}),
        ...(toolBudget.any() ? { toolBudgets: toolBudget.snapshot() } : {}),
        ...(commandHistory.any() ? { outputDiffs: commandHistory.snapshot() } : {}),
        ...(fallbackChain?.any() ? { modelFallback: fallbackChain.snapshot() } : {}),
        ...(snapshotStore?.size() ? { editSnapshots: snapshotStore.snapshot() } : {}),
    });
    const presentSnapshots = () => {
        if (snapshotStore?.size()) present(snapshotStore.card());
    };
    const snapshot = async (step, phase = null) => {
        if (!checkpoint) return;
        try {
            await checkpoint.save(buildCheckpoint({
                step,
                messages,
                used,
                changed: [...changed],
                decisions,
                phase,
                model,
                task: prompt,
                budgets: { maxSteps, step, phase, tokens: used.total, elapsedMs: elapsed() },
            }));
        } catch (error) {
            notice({ kind: 'checkpoint_failed', text: String(error?.message ?? error).slice(0, 300), step });
        }
    };
    // A stop still tells the people following the run where it stopped; the structured reason is the contract.
    const finishStop = async (reason, step) => {
        const last = [...messages].reverse().find((message) => message.role === 'assistant' && typeof message.content === 'string' && message.content.trim());
        const heading = `> Stopped early (${reason.reason}): ${reason.detail}.`;
        const summary = `${heading}\n\n${last?.content?.trim() ?? ''}`.trim() + (await platformSections());
        presentSnapshots();
        emit.delta(summary);
        await snapshot(step, currentPhase);
        return { summary, steps: step, ...featureSummary(), ...(latestPlan ? { plan: latestPlan } : {}), stopped: { reason: reason.reason, detail: reason.detail, atStep: step }, ...(assumptions.list().length ? { assumptions: assumptions.list() } : {}), ...(questionAllowance.used ? { questionBudget: { used: questionAllowance.used, limit: questionAllowance.limit } } : {}) };
    };

    // Model/tool replay goes through the cassette; a live tool call is retried only under the read/search policy and a
    // bounded fallback. Every fallback is visible in the policy audit.
    const liveTool = async (name, rawArguments, step = null) => {
        // Dry-run gate: a mutating call is described first. `confirm` mode holds it until the model repeats it with
        // confirm:true (the toggle is stripped before the dispatcher sees the arguments).
        let effectiveArguments = rawArguments;
        if (dryRunMode !== 'off') {
            const parsed = parseArguments(rawArguments);
            const preview = previewToolCall(name, parsed);
            if (preview) {
                present(previewCard(preview, { step }));
                if (dryRunMode === 'confirm' && parsed.confirm !== true) return { ok: false, output: confirmationNote(preview, name), needsConfirmation: true };
                if (parsed.confirm === true) effectiveArguments = JSON.stringify(preview.args);
            }
        }
        const before = hooksFor(hookConfig, 'before_tool', name);
        if (before.length) {
            const results = await runHooks(before, 'before_tool', name, { cwd: workspaceRoot });
            const report = renderHookReport(results);
            if (results.some((result) => !result.ok)) return { ok: false, output: `BLOCKED BY HARNESS HOOK:${report}` };
        }
        // Tool budgets: a hard refusal at 100% of the quota, so the call never runs and the run keeps its limits visible.
        const allowance = toolBudget.before(name);
        if (!allowance.allowed) {
            toolBudget.refuse(allowance);
            present(toolBudget.card());
            return { ok: false, output: refusalText(allowance, toolBudget.warnAt) };
        }
        const startedAt = now();
        const result = await callToolWithPolicy(tools, name, effectiveArguments, { config: retryConfig, sleepImpl });
        if (result.fallbackUsed) policy?.noteFallback(name, result.fallbackName, step, `after ${result.attempts} attempt${result.attempts === 1 ? '' : 's'}`);
        const timing = toolBudget.after(name, now() - startedAt);
        if (timing.warning) present(toolBudget.card());
        const after = hooksFor(hookConfig, 'after_tool', name);
        if (after.length) {
            const results = await runHooks(after, 'after_tool', name, { cwd: workspaceRoot });
            const report = renderHookReport(results);
            if (report) result.outcome = { ...result.outcome, output: `${result.outcome?.output ?? ''}${report}` };
        }
        return result.outcome;
    };
    const runTool = async (name, rawArguments, step = null) => {
        if (cassette) {
            const replayed = cassette.replayTool(name, rawArguments);
            if (replayed) return replayed;
        }
        // A repo_map is expensive to rebuild and rarely changes: reuse it until the base commit, the file count or the
        // agent's own writes move. Cassettes are left alone so replay order stays exact.
        if (!cassette && canonicalToolName(name) === 'repo_map') {
            const args = parseArguments(rawArguments);
            const key = `${Number.isInteger(args.depth) ? args.depth : 3}:${Number.isInteger(args.max_entries) ? args.max_entries : 400}`;
            if (!mapFingerprint || mapFingerprintWrites !== changeCalls) {
                mapFingerprint = await repoMapFingerprint(workspaceRoot, { writes: changeCalls });
                mapFingerprintWrites = changeCalls;
            }
            const { value, cached } = await repoMaps.lookup(key, mapFingerprint, () => liveTool(name, rawArguments, step));
            if (cached) notice({ kind: 'repo_map_cached', key, step });
            return value;
        }
        const outcome = await liveTool(name, rawArguments, step);
        if (cassette) await cassette.recordTool(name, rawArguments, outcome);
        return outcome;
    };

    /** The tool-policy gate before dispatch: returns true when the call was refused (and already answered). */
    const refusedByPolicy = (id, name, args, step) => {
        if (approvalFor(name) === 'before') {
            const output = `BLOCKED BY HARNESS APPROVAL: ${name} needs a person's approval before it runs. Ask for approval or finish without calling it.`;
            emit.toolEnd(id, false, output);
            messages.push({ role: 'tool', tool_call_id: id, content: `ERROR: ${output}` });
            notice({ kind: 'harness_approval', tool: name, action: 'before', text: output, step });
            return true;
        }
        if (!policy) return false;
        const verdict = policy.check({ tool: name, args, step });
        if (verdict.allowed) return false;
        const output = `ERROR: ${verdict.output}`;
        emit.toolEnd(id, false, verdict.output);
        messages.push({ role: 'tool', tool_call_id: id, content: output });
        notice({ kind: 'tool_policy', tool: verdict.canonical, action: 'denied', text: verdict.output, step });
        return true;
    };

    // Arguments are checked, then repaired against the tool's own schema before anything is dispatched. A repaired call
    // is reported (notice + runtime card + a line in the tool result) and executed once; the model does not see a
    // repairable mistake as a hard error.
    const prepareCall = (name, rawArguments, step = null) => {
        const checked = checkArguments(rawArguments, name || 'the tool');
        if (checked.error || !toolArgRepair) return checked;
        const repaired = repairToolArguments(definitions, name, checked.args);
        if (repaired.error) return { error: `ERROR: ${repaired.error}` };
        if (!repaired.repairs.length) return { args: repaired.args };
        recordRuntimeFeature('repair', {
            tool: name,
            repairs: repaired.repairs.map((repair) => ({ field: repair.field, kind: repair.kind, ...(repair.from !== undefined ? { from: repair.from } : {}), ...(repair.to !== undefined ? { to: repair.to } : {}) })),
        }, step);
        notice({ kind: 'runtime_features', feature: 'tool_args_repaired', tool: name, repairs: repaired.repairs, step });
        return { args: repaired.args, repairs: repaired.repairs };
    };

    // Shared tail of every ordinary tool call, in call order even when the calls themselves ran in parallel.
    const finishGeneric = async (id, name, checked, outcome, step) => {
        const canonical = canonicalToolName(name);
        let output = outcome.output;
        if (outcome.ok && canonical === 'read_file') {
            // The same read of unchanged content costs a line, not the whole file again (unless compaction removed the first one).
            const key = `${name}:${JSON.stringify(Object.entries(checked.args).sort())}`;
            const hash = createHash('sha1').update(String(outcome.output)).digest('hex');
            const prior = readCache.get(key);
            if (prior?.hash === hash) output = `[unchanged since your last read at step ${prior.step} (${String(outcome.output).length} chars, same content): use that earlier output instead of reading it again]`;
            else readCache.set(key, { step, hash, id });
        }
        // A large output is summarised before it enters the context; the raw file stays in the workspace.
        if (outcome.ok && typeof output === 'string' && output.length > outputBudget) {
            const compacted = await compactToolOutput(workspaceRoot, output, { tool: name, budgetChars: outputBudget });
            output = compacted.summary;
            recordRuntimeFeature('summary', { tool: name, chars: compacted.stats.chars, lines: compacted.stats.lines, errors: compacted.stats.errors, ...(compacted.rawPath ? { rawPath: compacted.rawPath } : {}) }, step);
            notice({ kind: 'runtime_features', feature: 'tool_output_summarised', tool: name, chars: compacted.stats.chars, ...(compacted.rawPath ? { rawPath: compacted.rawPath } : {}), step });
        }
        // A repeat command's output is compared with its previous run: one short note says what changed, instead of the
        // model having to notice it by re-reading. The raw output is the baseline, before any summarisation.
        if (outcome.ok && canonical === 'run_command' && typeof checked.args?.command === 'string') {
            const diff = commandHistory.compare(checked.args.command, String(outcome.output ?? ''));
            if (diff.changed) {
                output = `${diffNote(diff, { command: checked.args.command })}\n${output}`;
                present(commandHistory.card());
            }
        }
        if (checked.repairs?.length) output = `[platform note] your arguments were repaired before this call: ${describeRepairs(checked.repairs)}.\n${output}`;
        const changedBefore = changed.size;
        if (canonical === 'run_command' || canonical === 'run_tests') ranCommand = true;
        if (outcome.ok && canonical === 'todo_write') lastTodos = checked.args.todos ?? checked.args.todoList ?? lastTodos;
        if (outcome.ok && !outcome.needsConfirmation && WRITE_TOOLS.includes(canonical)) {
            changeCalls += 1;
            const paths = ['path', 'file_path', 'filePath', 'to', 'from'].map((key) => checked.args[key]).filter((value) => typeof value === 'string' && value);
            for (const path of paths.length ? paths : [`${canonical}#${changeCalls}`]) changed.add(path);
            stuck.reset(); // the work changed: running the same command again is legitimate
        }
        // A tool may ask for a card to be shown (the plan); the controller validates it like any other.
        if (outcome.ok && outcome.card && typeof emit.present === 'function') emit.present(outcome.card);
        if (approvalFor(name) === 'after') {
            output = `${output}\n\n[approval required after execution: ${name} must be reviewed by a person]`;
        }
        emit.toolEnd(id, outcome.ok || outcome.needsConfirmation === true, clip(redact(output, apiKey), 4000));
        messages.push({ role: 'tool', tool_call_id: id, content: outcome.ok || outcome.needsConfirmation ? output : `ERROR: ${output}` });
        return {
            productive: changed.size > changedBefore || (outcome.ok && !outcome.needsConfirmation && !READ_TOOLS.has(canonical)),
            needsApproval: outcome.needsApproval === true || /needs[_-]?approval/i.test(String(output)),
        };
    };

    // A stuck nudge either stays the single line it always was, or (with recovery on) adds one strategy-change note and
    // asks for a plan on the next turn. The attempt count is bounded.
    const noteStuck = (nudge) => {
        if (!nudge) return;
        pending.push(nudge);
        if (!recoveryLeft) return;
        recoveryLeft -= 1;
        planningExpected = true;
        pending.push({ kind: 'loop_recovery', text: 'Stop repeating that. Before the next tool call, write a short plan (no tool call) saying what you will do differently and how you will verify it; then take one concrete verification step.' });
    };

    // Context management: account for where the tokens are, stub the oldest tool results first, then summarise the oldest
    // third when that is the cheaper move. The same report feeds the job's budget card and the pruning preview.
    let lastBudgetEmit = 0;
    const manageContext = async () => {
        const report = accountContext({ messages, definitions, budgetTokens: contextBudgetTokens });
        const before = report.total;
        const preview = pruningPreview({ messages, budgetTokens: contextBudgetTokens });
        const shouldShow = report.overBudget || before >= lastBudgetEmit + Math.max(4_000, Math.round(contextBudgetTokens * 0.15));
        if (shouldShow) {
            lastBudgetEmit = before;
            present(budgetCard(report, preview));
        }
        if (!report.overBudget) return;
        const choice = chooseCompaction(report, preview);
        if (choice === 'none') return;
        const ids = choice === 'stub' || preview.stubs ? stubOldToolResults(messages, { budgetTokens: contextBudgetTokens }) : [];
        for (const [key, entry] of readCache) if (ids.includes(entry.id)) readCache.delete(key);
        let summarised = false;
        let summary = '';
        if (choice === 'summarise' && estimateTokens(messages) > contextBudgetTokens && messages.length >= summarisedAt + 6) {
            const span = oldestSpan(messages);
            if (span) {
                const slice = messages.slice(span.start, span.end);
                const fresh = spanSources(slice);
                // Citations already carried by an earlier summary stay: compaction never loses its sources.
                for (const tool of fresh.tools) carriedSources.tools.add(tool);
                for (const reference of fresh.references) carriedSources.references.add(reference);
                const sources = { tools: [...carriedSources.tools].slice(-30), references: [...carriedSources.references].slice(-40) };
                // Decisions, written files and unresolved errors survive even when the summariser model forgets them.
                const structure = mergeStructure(carriedStructure, structuredSpan(slice));
                Object.assign(carriedStructure, structure);
                try {
                    const result = await ask({ model, stream: false, messages: [{ role: 'system', content: PROGRESS_SYSTEM }, { role: 'user', content: renderTranscript(slice) }], ...generationBody({ temperature: generation.temperature, maxTokens: 900 }) }, activeProvider);
                    countUsage(result);
                    summary = String(result?.choices?.[0]?.message?.content ?? '').trim();
                } catch (error) {
                    if (signal?.aborted) throw error;
                }
                if (!summary) summary = mechanicalDigest(slice);
                summary = redact(summary, apiKey);
                // The tool and file names survive even if the summariser forgot them: citations are not optional.
                applySummary(messages, span, progressNote(summary, lastTodos, sources, structure));
                readCache.clear();
                summarised = true;
                summarisedAt = messages.length;
            }
        }
        if (ids.length || summarised) {
            notice({ kind: 'context_compacted', stubbed: ids.length, summarised, tokensBefore: before, tokensAfter: estimateTokens(messages), ...(summarised ? { summary: clip(summary, 1500) } : {}) });
            const after = accountContext({ messages, definitions, budgetTokens: contextBudgetTokens });
            if (after.overBudget !== report.overBudget || summarised) present(budgetCard(after, pruningPreview({ messages, budgetTokens: contextBudgetTokens })));
        }
    };

    for (let step = startStep; step <= maxSteps; step++) {
        // Steering arrives at a step boundary, never in the middle of a tool batch.
        if (steering && typeof steering.drain === 'function') {
            let incoming = [];
            try { incoming = await steering.drain(); } catch { incoming = []; }
            for (const item of incoming) {
                messages.push({ role: 'user', content: steeringNote(item, step) });
                notice({ kind: 'steering', text: item.text, source: item.source, step });
            }
        }
        // Budgets and per-phase limits end cleanly, with a reason, before spending another model call.
        const budgetStop = stopController?.budgetReason({ step, maxSteps, used, elapsedMs: elapsed() });
        if (budgetStop) return finishStop(budgetStop, Math.max(1, step - 1));
        if (phaseBudget) {
            const tracked = phaseBudget.track({ step, used, elapsedMs: elapsed() });
            if (tracked.phase && currentPhase !== tracked.phase.name) {
                currentPhase = tracked.phase.name;
                notice({ kind: 'phase_changed', phase: currentPhase, step });
            }
            if (tracked.reason) {
                const extended = phaseBudget.extend(tracked.phase.name);
                notice({ kind: extended ? 'budget_extension' : 'budget_exhausted', phase: tracked.phase.name, reason: tracked.reason, step });
                if (!extended) return finishStop({ reason: 'budget', detail: `the ${tracked.phase.name} phase ran out of ${tracked.reason}` }, Math.max(1, step - 1));
            }
        }
        cacheFriendlyMessages(messages, cacheLayout);
        await manageContext();
        compact(messages);
        const budget = budgetNote(step, maxSteps);
        if (budget) pending.push(budget);
        for (const note of pending.splice(0)) {
            messages.push({ role: 'user', content: `[platform note] ${note.text}` });
            notice({ kind: note.kind, text: note.text, step });
        }
        // The changed-files note the model sees is refreshed at the first step and after every write, never every step.
        if (changeCalls !== lastSummaryChangeCalls || (step === startStep && lastSummaryChangeCalls < 0)) {
            lastSummaryChangeCalls = changeCalls;
            await refreshChangeSummary();
        }
        // The last step is a wrap-up: no tools, and the model is told it is out of steps, so a long job ends with a summary of
        // what was done and what is left instead of an error that throws the work away.
        const lastStep = step === maxSteps && maxSteps > 1;
        if (lastStep) {
            messages.push({
                role: 'user',
                content: 'You are out of steps. Do not call any more tools. Write your final summary now: what is done, what is not done and where you stopped, and anything a reviewer must check. Be honest that the work is unfinished.',
            });
        }
        const phase = phaseModel();
        // Cost-aware downgrade: a configured cheaper model may serve a low-risk phase under budget pressure. Quality
        // phases never switch, and every switch is recorded rather than made silently.
        const budgetChoice = modelChooser.choose({
            phase: currentPhase,
            baseModel: phase?.model ?? model,
            pressure: budgetPressure({
                used,
                tokenBudget: stopController?.tokenBudget ?? 0,
                elapsedMs: elapsed(),
                timeBudgetMs: stopController?.timeBudgetMs ?? 0,
                step,
                maxSteps,
            }),
        });
        if (budgetChoice.changed) {
            recordRuntimeFeature('downgrade', { phase: currentPhase, from: phase?.model ?? model, to: budgetChoice.model, reason: budgetChoice.reason }, step);
            notice({ kind: 'runtime_features', feature: 'model_downgraded', phase: currentPhase, from: phase?.model ?? model, to: budgetChoice.model, reason: budgetChoice.reason, step });
        }
        const activeModel = budgetChoice.model;
        const activeGeneration = { ...generation, ...(phase?.temperature !== undefined ? { temperature: phase.temperature } : {}) };
        const stepBody = { ...generationBody(activeGeneration), ...(lastStep ? { model: activeModel, messages, stream: false } : { model: activeModel, messages, tools: definitions, tool_choice: 'auto', stream: false }) };
        let result;
        try {
            result = await ask(stepBody, activeProvider);
        } catch (error) {
            if (signal?.aborted || !(error instanceof ModelApiError)) throw error;
            // Repeated provider failure (its own retries inside `complete` are exhausted): continue on a configured
            // fallback. Never on the wrap-up step, and never for publication, which runs outside this loop.
            const decision = fallbackChain?.decide({ model: activeProvider?.model ?? activeModel, baseUrl: activeProvider?.baseUrl ?? baseUrl, step, lastStep, publication: false, error });
            if (!decision) throw error;
            activeProvider = decision.provider;
            present(fallbackChain.card());
            result = await ask(stepBody, activeProvider);
        }
        const message = result?.choices?.[0]?.message;
        if (!message) throw new ModelApiError('The model API returned no message');
        countUsage(result);
        if (typeof message.content === 'string' && message.content.trim()) {
            decisions.push(message.content.trim().slice(0, 600));
            if (decisions.length > 20) decisions.shift();
        }
        // After the model call: a crash during the tool batch resumes this step (the dangling call is asked again).
        await snapshot(step, currentPhase);

        const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content
            : typeof message.reasoning === 'string' ? message.reasoning : '';
        if (reasoning && reflection !== 'off' && typeof emit.reasoning === 'function') {
            emit.reasoning(reflection === 'full' ? redact(reasoning, apiKey).slice(0, 4000) : clip(redact(reasoning, apiKey), 800));
        }

        const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
        // A recovery plan is for one response only: if the model went back to tools, the next text is a normal answer.
        if (calls.length) planningExpected = false;
        if (!calls.length) {
            const text = typeof message.content === 'string' ? message.content.trim() : '';
            if (!text) throw new ModelApiError('The model finished without an answer');
            // Recovery asked for a plan: it is a step in the run, not the final answer.
            if (planningExpected && !lastStep) {
                planningExpected = false;
                messages.push({ role: 'assistant', content: text }, { role: 'user', content: '[platform note] Plan received. Execute the smallest concrete verification step now, then report what changed.' });
                notice({ kind: 'recovery_plan', text: clip(text, 800), step });
                await snapshot(step, currentPhase);
                continue;
            }
            // Changed some files and never ran anything: run the inferred targeted checks before accepting the answer.
            // A failing check buys ONE repair turn with the failing output; the platform never installs anything.
            if (!lastStep && selfCheck && !selfChecked && changed.size && !ranCommand) {
                selfChecked = true;
                const files = changed.size;
                let outcome = null;
                // Checks run only for platform-driven runs (changedFiles is the platform's reporter): the loop has no
                // other reliable way to know the checkout a bare tools object works in.
                if (checkRunner && typeof changedFiles === 'function') {
                    try {
                        outcome = await checkRunner({ root: workspaceRoot, changed: [...changed], env: process.env });
                    } catch { outcome = null; }
                }
                const results = outcome?.results ?? [];
                if (results.length) {
                    ranCommand = true;
                    const failed = failedChecks(outcome).length;
                    notice({ kind: 'targeted_checks', files, ran: results.length, failed, confidence: outcome.confidence, skipped: outcome.skipped.length, commands: results.map((result) => result.command), step });
                    if (checkLoopDecision({ failed, repaired: false, ran: true }) === 'repair') {
                        checksRepairUsed = true;
                        recordRuntimeFeature('test_fix', { triggered: true, remaining: failed, commands: results.map((result) => result.command) }, step);
                        notice({ kind: 'runtime_features', feature: 'test_fix_loop', failed, commands: results.map((result) => result.command), step });
                        messages.push({ role: 'assistant', content: text }, { role: 'user', content: `[platform note] ${renderTestFixPrompt(outcome)}` });
                        await snapshot(step, currentPhase);
                        continue;
                    }
                    // The checks passed: tell the model what ran, then let it give its final answer.
                    messages.push({ role: 'assistant', content: text }, { role: 'user', content: `[platform note] ${renderTargetedChecks(outcome)}` });
                    await snapshot(step, currentPhase);
                    continue;
                }
                if (!results.length) {
                    const reminder = `You changed ${files} file${files === 1 ? '' : 's'} and ran nothing: run the project's tests (project_commands shows how, run_tests runs them) or say why you cannot, then give your final answer.`;
                    messages.push({ role: 'assistant', content: text }, { role: 'user', content: `[platform note] ${reminder}` });
                    notice({ kind: 'self_check', files, text: reminder, step });
                    await snapshot(step, currentPhase);
                    continue;
                }
            }
            // After the one repair turn, run the same checks once more: whatever still fails is stated in the final
            // answer, never quietly dropped.
            if (!lastStep && selfCheck && checksRepairUsed && !checksReported && changed.size && typeof changedFiles === 'function') {
                checksReported = true;
                let outcome = null;
                try {
                    outcome = checkRunner ? await checkRunner({ root: workspaceRoot, changed: [...changed], env: process.env }) : null;
                } catch { outcome = null; }
                const results = outcome?.results ?? [];
                if (results.length) {
                    ranCommand = true;
                    const failed = failedChecks(outcome);
                    remainingChecks = renderRemainingChecks(outcome);
                    recordRuntimeFeature('test_fix', { triggered: true, remaining: failed.length, commands: results.map((result) => result.command) }, step);
                    if (failed.length) notice({ kind: 'targeted_checks_remaining', ran: results.length, failed: failed.length, commands: failed.map((result) => result.command), step });
                    notice({ kind: 'runtime_features', feature: 'test_fix_remaining', remaining: failed.length, step });
                }
            }
            // Before the final answer: settle the declared acceptance checks once. Unmet, the agent gets one corrective
            // turn; whatever still remains is stated in the final answer, never silently dropped.
            if (!lastStep && contractStop) {
                const verdict = await contractStop();
                const status = contractStop.status?.();
                const met = verdict === true || verdict?.satisfied === true;
                if (!met && status && !contractRepaired) {
                    contractRepaired = true;
                    const unmet = status.results.filter((entry) => entry.status !== 'passed');
                    messages.push({ role: 'assistant', content: text }, { role: 'user', content: renderContractRepair(status) });
                    notice({ kind: 'contract_unmet', remaining: unmet.length, checks: unmet.slice(0, 6).map((entry) => entry.status), step });
                    await snapshot(step, currentPhase);
                    continue;
                }
            }
            const outputValidation = validateOutput(text, outputContract);
            if (!outputValidation.ok && !alreadyRepaired(messages)) {
                messages.push({ role: 'assistant', content: text }, { role: 'user', content: repairMessage(outputValidation.problems) });
                notice({ kind: 'output_repair', problems: outputValidation.problems.length, step });
                await snapshot(step, currentPhase);
                continue;
            }
            // Self-critique: one critic pass compares the diff with the task; a blocking finding buys one fix loop, never two.
            if (critiqueMode !== 'off' && !critiqueDone && !lastStep) {
                let diff = '';
                try { diff = await collectDiff(workspaceRoot); } catch { diff = ''; }
                const trigger = shouldCritique(critiqueMode, { changedCount: changed.size, hasDiff: Boolean(diff.trim()), lastStep, alreadyCritiqued: critiqueDone });
                if (trigger) {
                    critiqueDone = true;
                    let critique = null;
                    try {
                        const result = await ask({ model, stream: false, messages: [{ role: 'system', content: CRITIC_SYSTEM }, { role: 'user', content: buildCritiquePrompt({ task: prompt, diff, summary: text, changed: [...changed] }) }], ...generationBody({ temperature: 0, maxTokens: 800 }) }, activeProvider);
                        countUsage(result);
                        critique = parseCritique(result?.choices?.[0]?.message?.content);
                    } catch (error) {
                        if (signal?.aborted) throw error;
                    }
                    present(critiqueCard(critique, { mode: critiqueMode, diffChars: diff.length, changed: changed.size }));
                    if (critique?.blocking) {
                        messages.push({ role: 'assistant', content: text }, { role: 'user', content: critiqueRepair(critique) });
                        await snapshot(step, currentPhase);
                        continue;
                    }
                }
            }
            const outputRemaining = outputValidation.ok ? '' : remainingProblem(outputValidation.problems);
            const remaining = contractRemaining();
            const summary = (lastStep ? `> Ran out of its step budget (${maxSteps} steps): this is the state it stopped in.\n\n${text}` : text) + (remaining ? `\n\n${remaining}` : '') + outputRemaining + (remainingChecks ? `\n\n${remainingChecks}` : '') + (await platformSections());
            presentSnapshots();
            emit.delta(summary);
            return { summary, steps: step, ...featureSummary(), ...(latestPlan ? { plan: latestPlan } : {}), ...(assumptions.list().length ? { assumptions: assumptions.list() } : {}), ...(questionAllowance.used ? { questionBudget: { used: questionAllowance.used, limit: questionAllowance.limit } } : {}), ...(lastStep ? { budgetExhausted: true, ...(stopController ? { stopped: { reason: 'budget', detail: `the ${maxSteps}-step budget is exhausted`, atStep: step } } : {}) } : {}) };
        }
        // Asked for tools on the wrap-up turn: they are not run, and the run ends as it always did.
        if (lastStep) break;

        // Failure memory: a warning about a similar past failure goes in BEFORE the risky call runs, as the note that
        // precedes the assistant's tool batch (a tool result cannot be inserted between a call and its result).
        const warning = failureWarnings.warningsFor(calls.map((call) => ({ name: String(call.function?.name ?? ''), args: parseArguments(call.function?.arguments) })), { step });
        if (warning) {
            messages.push({ role: 'user', content: warning.text });
            recordRuntimeFeature('failure', { ids: warning.matches.map((match) => match.id), reasons: warning.matches.map((match) => match.reason) }, step);
            notice({ kind: 'runtime_features', feature: 'failure_memory', ids: warning.matches.map((match) => match.id), step });
        }
        messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: calls });
        // Independent reads/searches in one model response run together (bounded); their results are still consumed in
        // call order below, so the transcript and the model's view are unchanged.
        const parallel = new Map();
        if (parallelTools && calls.length > 1) {
            const candidates = [];
            for (const [callIndex, call] of calls.entries()) {
                const name = String(call.function?.name ?? '');
                if (!PARALLEL_SAFE.has(canonicalToolName(name))) continue;
                const checked = prepareCall(name, call.function?.arguments, step);
                if (checked.error) continue;
                const verdict = policy ? policy.check({ tool: name, args: checked.args, step }) : { allowed: true };
                const denied = approvalFor(name) === 'before' ? { allowed: false, output: `BLOCKED BY HARNESS APPROVAL: ${name} needs a person's approval before it runs.` } : verdict;
                candidates.push({ callIndex, call, name, checked, policyVerdict: denied });
            }
            if (candidates.length > 1) {
                const pendingRuns = [];
                for (const candidate of candidates) {
                    const id = String(candidate.call.id ?? `call-${step}-${candidate.callIndex}`);
                    emit.toolStart(id, candidate.name, clip(redact(candidate.call.function?.arguments, apiKey), 2000));
                    if (!candidate.policyVerdict.allowed) {
                        parallel.set(candidate.callIndex, { id, name: candidate.name, checked: candidate.checked, outcome: { ok: false, output: candidate.policyVerdict.output } });
                        continue;
                    }
                    // Cassette entries are consumed and written in call order, whatever the wall-clock completion order.
                    const replayed = cassette ? cassette.replayTool(candidate.name, JSON.stringify(candidate.checked.args)) : null;
                    if (replayed) parallel.set(candidate.callIndex, { id, name: candidate.name, checked: candidate.checked, outcome: replayed });
                    else pendingRuns.push({ ...candidate, id });
                }
                await mapLimit(pendingRuns, PARALLEL_LIMIT, async ({ callIndex, name, checked, id }) => {
                    const outcome = await liveTool(name, JSON.stringify(checked.args), step);
                    parallel.set(callIndex, { id, name, checked, outcome });
                });
                if (cassette && cassette.mode === 'record') {
                    for (const candidate of pendingRuns) await cassette.recordTool(candidate.name, JSON.stringify(candidate.checked.args), parallel.get(candidate.callIndex).outcome);
                }
            }
        }
        let batchProductive = false;
        let batchNeedsApproval = false;
        for (const [callIndex, call] of calls.entries()) {
            const id = String(call.id ?? `call-${step}-${callIndex}`);
            const name = String(call.function?.name ?? '');
            if (parallel.has(callIndex)) {
                const { checked, outcome } = parallel.get(callIndex);
                const result = await finishGeneric(id, name, checked, outcome, step);
                batchProductive = batchProductive || result.productive;
                batchNeedsApproval = batchNeedsApproval || result.needsApproval;
                const nudge = stuck.record(name, call.function?.arguments, outcome.ok, outcome.output);
                noteStuck(nudge);
                continue;
            }
            emit.toolStart(id, name, clip(redact(call.function?.arguments, apiKey), 2000));
            // Malformed arguments (often a reply cut off mid-JSON) are an error the model can fix, never a crash or a silent {}.
            const checked = prepareCall(name, call.function?.arguments, step);
            if (checked.error) {
                emit.toolEnd(id, false, checked.error);
                messages.push({ role: 'tool', tool_call_id: id, content: checked.error });
                const nudge = stuck.record(name, call.function?.arguments, false, checked.error);
                noteStuck(nudge);
                continue;
            }
            // Policy enforcement happens before any special loop tool or dispatcher sees the call.
            if (refusedByPolicy(id, name, checked.args, step)) continue;
            // The plan graph is a loop-owned tool: it is stored as a living card and never reaches the dispatcher.
            if (name === 'plan_write') {
                const normalized = normalizePlanGraph(parseArguments(call.function?.arguments));
                if (normalized.error) {
                    const problem = `ERROR: ${normalized.error}`;
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                latestPlan = normalized.plan;
                present(planCard(latestPlan));
                emit.toolEnd(id, true, 'Plan saved and shown in the session.');
                messages.push({ role: 'tool', tool_call_id: id, content: planAck(latestPlan) });
                continue;
            }
            // Escalation: the question ends the turn instead of a guess. The platform's answer flow shows it, parks the
            // job and runs it again with the answer; the card says what the agent would assume without one.
            if (name === 'request_help' && canEscalate) {
                const { help, error } = parseHelp(parseArguments(call.function?.arguments));
                if (error) {
                    const problem = `ERROR: ${error}`;
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                if (helpsUsed >= helpLimit) {
                    const problem = `ERROR: you already asked once this run (limit ${helpLimit}). Decide with the least risky assumption, record it if it matters, and continue.`;
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                helpsUsed += 1;
                // The host owns the wire: `needsHelp` carries the dedicated escalation (and, on today's question
                // channel, the question that parks the job). Only a host without it falls back to plain questions here.
                if (typeof emit.needsHelp === 'function') emit.needsHelp(helpPayload(help, { step }));
                present(helpCard(help, { step }));
                emit.toolEnd(id, true, `Asked a person: ${help.question}`);
                if (typeof emit.needsHelp !== 'function') emit.questions([help.question]);
                return helpResult(help, { step });
            }
            // Edit snapshots: undo this run's changes from the backups taken before each write, all or a named few.
            if (name === 'restore_files' && snapshotStore) {
                const args = parseArguments(call.function?.arguments);
                const paths = Array.isArray(args.paths) ? args.paths.filter((entry) => typeof entry === 'string' && entry.trim()) : null;
                const restored = await snapshotStore.restore(paths);
                const ok = !restored.failed.length && (restored.restored.length > 0 || !restored.missing.length);
                const text = restoreAck(restored);
                emit.toolEnd(id, ok, text);
                messages.push({ role: 'tool', tool_call_id: id, content: ok ? text : `ERROR: ${text}` });
                for (const path of restored.restored) changed.add(path);
                if (restored.restored.length) {
                    changeCalls += 1;
                    stuck.reset();
                }
                present(snapshotStore.card());
                continue;
            }
            if (name === 'record_assumption') {
                const { assumption, error } = buildAssumption(parseArguments(call.function?.arguments));
                if (error) {
                    const problem = `ERROR: ${error}`;
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                const recorded = assumptions.record(assumption);
                if (!recorded) {
                    const problem = `ERROR: the assumption ledger is full (${assumptions.limit}); keep the list short and continue`;
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    continue;
                }
                emit.toolEnd(id, true, `Recorded assumption: ${recorded.statement}`);
                notice({ kind: 'assumption_recorded', text: recorded.statement, confidence: recorded.confidence, step });
                messages.push({ role: 'tool', tool_call_id: id, content: 'Recorded; it will be shown to the reviewer in the final summary. Continue with the task.' });
                continue;
            }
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
                const allowance = questionAllowance.take();
                if (!allowance.allowed) {
                    // The cap is a hard stop on asking. Force a recorded assumption so the decision is visible to the reviewer.
                    const statement = `Proceeding without an answer to: ${questions[0]}`;
                    const recorded = assumptions.record({ statement: statement.slice(0, 600), reason: 'clarifying-question budget exhausted', confidence: 'low', source: 'question_budget' });
                    const problem = `ERROR: the clarifying-question budget is exhausted (${allowance.limit} asked this run). An assumption was recorded for the reviewer: "${statement.slice(0, 200)}". Decide with the most reasonable assumption, call record_assumption if you need to change it, and continue without asking.`;
                    emit.toolEnd(id, false, problem);
                    messages.push({ role: 'tool', tool_call_id: id, content: problem });
                    notice({ kind: 'question_budget_exhausted', used: allowance.used, limit: allowance.limit, assumption: recorded?.statement ?? statement, step });
                    continue;
                }
                // The loop answers for the requester: no dispatcher, no final text, the turn ends on the questions.
                emit.toolEnd(id, true, `Asked the requester for information (${allowance.used}/${allowance.limit}).`);
                if (typeof emit.questions === 'function') emit.questions(questions, form);
                return { summary: '', steps: step, questions, form, questionBudget: { used: questionAllowance.used, limit: questionAllowance.limit }, ...(assumptions.list().length ? { assumptions: assumptions.list() } : {}) };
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
                        model, baseUrl, apiKey, fetchImpl, signal, requestTimeoutMs, maxRetries, generation, sleepImpl,
                        system: EXPLORE_SYSTEM,
                        tools: explore.tools,
                        reflection: 'off',
                        autonomous: true,
                        recordAssumptions: false,
                        recordPlan: false,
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
            const outcome = await runTool(name, JSON.stringify(checked.args), step);
            const finished = await finishGeneric(id, name, checked, outcome, step);
            batchProductive = batchProductive || finished.productive;
            batchNeedsApproval = batchNeedsApproval || finished.needsApproval;
            const nudge = stuck.record(name, call.function?.arguments, outcome.ok, outcome.output);
            noteStuck(nudge);
        }
        // The batch is durable before the loop spends another model call.
        await snapshot(step, currentPhase);
        // Success, no-progress and approval are checked only at this safe boundary.
        if (stopController) {
            const success = await stopController.successReason({ step, messages, changed: [...changed], used });
            if (success) return finishStop(success, step);
            stopController.noteProgress(batchProductive);
            const escalation = stopController.progressEscalation();
            if (escalation) {
                pending.push(escalation);
                notice({ kind: escalation.kind, text: escalation.text, step });
            }
            const progress = stopController.progressReason();
            if (progress) return finishStop(progress, step);
            const approval = await stopController.approvalReason({ step, messages, needsApproval: batchNeedsApproval, used });
            if (approval) return finishStop(approval, step);
        }
    }
    throw new ModelApiError(`The agent used all ${maxSteps} steps without finishing`);
}
