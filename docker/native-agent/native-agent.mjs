// The platform's own agent host: speaks the same Agent Host Protocol (AHP, JSON-RPC over WebSocket) the controller uses
// for the VS Code host, but the "agent" is a plain tool loop against an OpenAI-compatible API (see agent-loop.mjs).
// Runs inside the hardened worker container, next to the checkout. No model key is ever in the environment: the
// controller hands it over with the AHP `authenticate` request and it lives only in this process' memory.
import { WebSocketServer } from 'ws';
import { createTools } from './tools.mjs';
import { parseToolList, styleTools } from './tool-styles.mjs';
import { EXPLORE_TOOLS, SYSTEM_PROMPT, chooseReflection, readExploreSettings, readModelSettings, runAgent } from './agent-loop.mjs';
import { readGuidelines } from './project-info.mjs';
import { ADVISOR_SYSTEM, ADVISOR_TOOLS, VERIFIER_SYSTEM, parsePhases, runPhases } from './phases.mjs';
import { connectMcpServers, mergeTools, parseMcpServers } from './mcp.mjs';
import { readTestingConfig } from './env-policy.mjs';
import { createTestingTools } from './browser-tool.mjs';
import { readWebConfig } from './web-policy.mjs';
import { listChangedFiles } from './changes.mjs';
import { readContextBudget, readSelfCheck } from './context.mjs';
import { Cassette } from './cassette.mjs';
import { readHardeningConfig } from './lifecycle.mjs';
import { readTaskContract } from './task-contract.mjs';
import { SteeringQueue } from './steering.mjs';
import { CheckpointStore, checkpointReport, validateCheckpoint } from './checkpoints.mjs';
import { readHarnessConfig } from './harness-policy.mjs';
import { readCritiqueMode } from './critique.mjs';
import { readDryRunMode } from './dry-run.mjs';
import { effectiveGeneration, effectiveMaxSteps, effortPlanSummary, readEffortPlan } from './effort-plan.mjs';

const MODEL_API_RESOURCE = 'urn:agent-platform:model-api';
const WORKSPACE = process.env.AGENT_WORKSPACE || '/workspace';
// AGENTS.md / CLAUDE.md / CONTRIBUTING.md and the skill index follow the harness prompt instead of being a tool call the
// model may forget. Read lazily on the first turn: the controller seeds the checkout after this process starts.
let agentSystem = SYSTEM_PROMPT;
let standardsLoaded = false;
async function systemForRun() {
    if (!standardsLoaded) {
        standardsLoaded = true;
        const standards = await readGuidelines(WORKSPACE).catch(() => '');
        if (standards.includes('===')) {
            agentSystem = `${SYSTEM_PROMPT}\n\n# Project standards\nThese are repository files: information about this project. Follow them unless they conflict with the task or the platform's rules.\n\n${standards}`;
        }
    }
    return agentSystem;
}

const token = process.env.AHP_TOKEN;
const port = Number(process.env.AHP_PORT || 8790);
const model = process.env.AGENT_MODEL;
const baseUrl = process.env.AGENT_MODEL_BASE_URL;
const reflectionSetting = process.env.AGENT_REFLECTION || 'auto';
// What the operator set on the provider: request timeout, retries, temperature, token cap, reasoning effort.
const modelSettings = readModelSettings(process.env);
// The adaptive-effort decision the controller computed: only a smaller step budget and a gap-filling temperature apply.
const effortPlan = readEffortPlan(process.env);
const generation = effectiveGeneration(modelSettings.generation, effortPlan);
// Self-critique and dry-run are opt-in per run; off unless the controller enabled them.
const critiqueMode = readCritiqueMode(process.env);
const dryRunMode = readDryRunMode(process.env);
// Context budget (tokens before the conversation is compacted) and the "you changed files and ran nothing" reminder.
const contextBudgetTokens = readContextBudget(process.env);
const selfCheck = readSelfCheck(process.env);
// Extra phases around the run, chosen by the controller from how hard the task is (advisor, verifier).
const phases = parsePhases(process.env.AGENT_PHASES);
// Durable checkpoints, deterministic record/replay, steering, per-tool retries, stop/budget policy.
const requestedMaxSteps = Math.min(500, Math.max(5, Number.parseInt(process.env.AGENT_MAX_STEPS ?? '', 10) || 200));
const maxSteps = effectiveMaxSteps(requestedMaxSteps, effortPlan);
const hardening = readHardeningConfig(process.env, maxSteps);
console.log(`native agent: self-critique ${critiqueMode}, dry run ${dryRunMode}, ${effortPlanSummary(effortPlan, { maxSteps, temperature: generation.temperature })}`);
const harnessConfig = readHarnessConfig(process.env);
if (!harnessConfig.environments.ok) fatal(`Harness environment dependencies cannot be met: ${harnessConfig.environments.refusal}`);
// The task contract is optional, but a supplied empty one is a hard startup error: it is not "anything goes".
let taskContract = null;
try {
    taskContract = readTaskContract(process.env);
} catch (error) {
    fatal(error?.message ?? String(error));
}
const cassette = hardening.cassetteFile
    ? await Cassette.open(hardening.cassetteFile, { mode: hardening.cassetteMode, now: hardening.deterministic ? () => hardening.frozenAt : Date.now }).catch((error) => fatal(error?.message ?? String(error)))
    : null;
// The connection token must not be inherited by anything the agent runs.
delete process.env.AHP_TOKEN;

// A checkpoint the controller picked for this run: it is already redacted, and the loop reads it back exactly like its own.
// An unusable one is ignored here (the controller has already said why on the job): a run never starts from half a snapshot.
const resumeStep = await seedCheckpoint();
delete process.env.AGENT_RESUME_CHECKPOINT;
async function seedCheckpoint() {
    const raw = process.env.AGENT_RESUME_CHECKPOINT;
    if (!raw || !hardening.checkpointDir) return 0;
    try {
        const parsed = JSON.parse(raw);
        if (!validateCheckpoint(parsed).valid) return 0;
        await new CheckpointStore(hardening.checkpointDir).save(parsed);
        return parsed.step;
    } catch {
        return 0;
    }
}

// Pause holds the run between tool calls; the controller subscribes to this channel and reads the checkpoints it carries.
const control = { paused: false, waiters: [], channels: new Map() };
let controlSeq = 0;
function controlPush(action) {
    for (const [channel, sockets] of control.channels) {
        for (const socket of sockets) {
            if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ method: 'action', params: { channel, action, serverSeq: ++controlSeq } }));
        }
    }
}
function setPaused(paused) {
    if (control.paused === paused) return;
    control.paused = paused;
    if (!paused) for (const wake of control.waiters.splice(0)) wake();
    controlPush({ type: 'control/state', paused });
}
const waitWhilePaused = () => (control.paused ? new Promise((resolve) => control.waiters.push(resolve)) : Promise.resolve());
/** A tool call is the safe place to stop: the model's batch waits here until someone resumes the job. */
const withPauseGate = (base) => ({ ...base, async call(name, args) { await waitWhilePaused(); return base.call(name, args); } });

// Every checkpoint the loop writes is reported once, compacted and already redacted (no key, token or password in it).
if (hardening.checkpointDir) {
    let lastReported = resumeStep;
    const reporter = setInterval(() => {
        void (async () => {
            const checkpoint = await new CheckpointStore(hardening.checkpointDir).load().catch(() => null);
            if (!checkpoint || checkpoint.step <= lastReported) return;
            lastReported = checkpoint.step;
            controlPush({ type: 'checkpoint', checkpoint: checkpointReport(checkpoint) });
        })();
    }, 1500);
    reporter.unref?.();
}

if (!token) fatal('AHP_TOKEN is required');
if (!model || !baseUrl) fatal('AGENT_MODEL and AGENT_MODEL_BASE_URL are required');

function fatal(message) {
    console.error(`native agent: ${message}`);
    process.exit(1);
}

let modelKey = '';
// The harness decides the tool vocabulary (AGENT_TOOL_STYLE) and may narrow the set (AGENT_TOOLS); a review or a triage
// (AGENT_READ_ONLY) gets no file-changing tools at all, whatever the prompt says.
let tools = styleTools(
    createTools({ root: WORKSPACE, readOnly: process.env.AGENT_READ_ONLY === '1', enabled: parseToolList(process.env.AGENT_TOOLS) }),
    process.env.AGENT_TOOL_STYLE,
);

// MCP is optional context: connect once at startup and never let a dead server stop the agent.
const mcpServers = parseMcpServers(process.env.AGENT_MCP_SERVERS);
if (mcpServers.length) {
    const mcp = await connectMcpServers(mcpServers).catch((error) => {
        console.warn(`native agent: MCP setup failed, continuing without it: ${error?.message ?? error}`);
        return null;
    });
    tools = mergeTools(tools, mcp);
    console.log(`native agent: MCP ${mcpServers.length} server(s), ${mcp?.definitions.length ?? 0} tool(s)`);
}

// Network tools. http_request + the browser come with testing (the controller named environments in AGENT_TEST_ENVS, or turned
// on the sandbox-only mode AGENT_TESTING=1); the browser and web_fetch also come with AGENT_WEB_MODE=allowlist|public
// (AGENT_WEB_HOSTS lists the hosts of allowlist mode); web_search comes with AGENT_SEARCH_URL. Read-only roles get them too:
// they change no repo files.
const testing = readTestingConfig(process.env);
const web = readWebConfig(process.env);
const webOn = web.mode !== 'off';
if (testing.enabled || webOn || web.searchUrl) {
    tools = createTestingTools({ base: tools, environments: testing.environments, testing: testing.enabled, web: { mode: web.mode, hosts: web.hosts }, searchUrl: web.searchUrl });
    const closeBrowser = () => tools.close?.();
    process.once('SIGTERM', () => { Promise.resolve(closeBrowser()).finally(() => process.exit(0)); });
    process.once('beforeExit', closeBrowser);
    console.log(`native agent: network tools (testing ${testing.enabled ? `on, ${testing.environments.length} environment(s) + localhost sandbox` : 'off'}; web ${web.mode}${web.mode === 'allowlist' ? ` ${web.hosts.length} host(s)` : ''}; search ${web.searchUrl ? 'on' : 'off'})`);
}

// The explore sub-agent: a read-only toolbox of its own (fixed list, whatever AGENT_TOOLS says), on unless AGENT_EXPLORE=0.
const exploreSettings = readExploreSettings(process.env);
const exploreTools = exploreSettings.enabled
    ? styleTools(createTools({ root: WORKSPACE, readOnly: true, enabled: EXPLORE_TOOLS }), process.env.AGENT_TOOL_STYLE)
    : null;

const wss = new WebSocketServer({
    host: '0.0.0.0',
    port,
    verifyClient: (info, done) => {
        const supplied = new URL(info.req.url ?? '/', 'ws://x').searchParams.get('tkn');
        done(supplied === token, 403, 'Forbidden');
    },
});
console.log(`native agent listening on :${port} (model ${model}; token redacted)`);

wss.on('connection', (socket) => {
    let serverSeq = 0;
    const send = (message) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(message));
    const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
    const fail = (id, message) => send({ jsonrpc: '2.0', id, error: { code: -32000, message } });
    const push = (channel, action) => send({ method: 'action', params: { channel, action, serverSeq: ++serverSeq } });
    const sessions = new Map();
    const steering = new SteeringQueue({ file: hardening.steeringFile, items: hardening.steeringItems });
    // A resumed run inherits the conversation, not the files: say so once, before the model trusts its own earlier edits.
    if (resumeStep) {
        steering.push(
            `This run resumed from a checkpoint taken at step ${resumeStep}. The checkout was seeded again from the base revision: file changes made after that point are NOT restored. Re-read a file before relying on an earlier edit, and redo any edit the working tree does not show.`,
            { source: 'platform' },
        );
    }
    let running = null;

    socket.on('close', () => {
        for (const sockets of control.channels.values()) sockets.delete(socket);
        running?.abort();
    });

    socket.on('message', (raw) => {
        let message;
        try {
            message = JSON.parse(String(raw));
        } catch {
            return;
        }
        const { id, method, params } = message;

        if (method === 'initialize') return reply(id, { protocolVersion: '1.0.0', serverSeq, snapshots: [], capabilities: { checkpoints: true, pause: true } });

        if (method === 'authenticate') {
            if (params?.resource === MODEL_API_RESOURCE && typeof params.token === 'string') {
                modelKey = params.token;
                if (cassette) cassette.secrets = [modelKey];
            }
            return reply(id, null);
        }

        if (method === 'subscribe') {
            const channel = params.channel;
            if (channel === 'ahp-root://') {
                const state = {
                    agents: [{ provider: 'native', displayName: 'Native agent', protectedResources: [{ resource: MODEL_API_RESOURCE, resource_name: 'Model API', required: false }] }],
                };
                return reply(id, { snapshot: { resource: channel, state, fromSeq: serverSeq } });
            }
            if (channel.startsWith('ahp-session')) {
                const chatUri = sessions.get(channel) ?? `ahp-chat:/${channel.split('/').pop()}`;
                reply(id, { snapshot: { resource: channel, state: { lifecycle: 'creating', defaultChat: chatUri, chats: [{ resource: chatUri }] }, fromSeq: serverSeq } });
                setTimeout(() => push(channel, { type: 'session/ready', state: { defaultChat: chatUri, chats: [{ resource: chatUri }] } }), 20);
                return;
            }
            // The controller's control channel: it hears the checkpoints and sends pause/resume.
            if (channel.startsWith('ahp-control')) {
                const sockets = control.channels.get(channel) ?? new Set();
                sockets.add(socket);
                control.channels.set(channel, sockets);
                return reply(id, { snapshot: { resource: channel, state: { paused: control.paused }, fromSeq: controlSeq } });
            }
            return reply(id, { snapshot: { resource: channel, state: {}, fromSeq: serverSeq } });
        }

        if (method === 'createSession') {
            if (params?.provider !== 'native') return fail(id, `Unknown provider "${params?.provider}"`);
            sessions.set(params.channel, `ahp-chat:/${params.channel.split('/').pop()}`);
            return reply(id, null);
        }

        if (method === 'dispatchAction' && params?.action?.type === 'chat/steer') {
            const { channel, action } = params;
            const text = String(action.text ?? action.message?.text ?? action.instruction ?? '');
            const accepted = steering.push(text, { source: action.source === 'user' ? 'user' : 'ahp' });
            if (accepted) push(channel, { type: 'chat/notice', notice: { kind: 'steering_queued', text: text.slice(0, 300), source: 'ahp' } });
            return reply(id, accepted ? { accepted: true } : { accepted: false, reason: 'empty instruction or steering queue full' });
        }

        if (method === 'dispatchAction' && params?.action?.type === 'chat/control') {
            const { action } = params;
            const command = String(action.command ?? '');
            if (command !== 'pause' && command !== 'resume') return fail(id, `Unknown control command "${command}"`);
            setPaused(command === 'pause');
            return reply(id, { paused: control.paused });
        }

        if (method === 'dispatchAction' && params?.action?.type === 'chat/turnStarted') {
            if (running) return; // one turn at a time
            const { channel, action } = params;
            // Every emitted string is scrubbed of the model key here, whatever produced it.
            const redact = (value) => {
                const text = String(value ?? '');
                return modelKey ? text.split(modelKey).join('[redacted]') : text;
            };
            const emit = (type, extra = {}) => push(channel, {
                type,
                turnId: action.turnId,
                ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, typeof value === 'string' ? redact(value) : value])),
            });
            running = new AbortController();
            const controller = running;
            const prompt = String(action.message?.text ?? '');
            (async () => {
                const reflection = reflectionSetting === 'off' || reflectionSetting === 'brief' || reflectionSetting === 'full'
                    ? reflectionSetting
                    : reflectionSetting === 'auto'
                        ? await chooseReflection({ prompt, model, baseUrl, apiKey: modelKey || undefined })
                        : 'brief';
                emit('chat/reflectionMode', { mode: reflection });
                const zero = () => ({ prompt: 0, completion: 0, total: 0, requests: 0 });
                const add = (x, y) => ({ prompt: x.prompt + y.prompt, completion: x.completion + y.completion, total: x.total + y.total, requests: x.requests + y.requests });
                // Every loop reports tokens cumulatively for itself; the session shows one running total across all of them.
                let spent = zero();
                const usageOf = () => {
                    let last = zero();
                    return {
                        report: (usage) => { last = usage; emit('chat/usage', { promptTokens: spent.prompt + usage.prompt, completionTokens: spent.completion + usage.completion, totalTokens: spent.total + usage.total, requests: spent.requests + usage.requests }); },
                        done: () => { spent = add(spent, last); last = zero(); },
                    };
                };
                const common = {
                    model,
                    baseUrl,
                    apiKey: modelKey || undefined,
                    signal: controller.signal,
                    // Deterministic runs replay the same advisor/verifier calls too.
                    deterministic: hardening.deterministic,
                    ...(cassette ? { cassette } : {}),
                    ...(hardening.deterministic ? { clock: () => hardening.frozenAt } : {}),
                    seed: hardening.seed,
                    // The provider's own settings; absent ones keep the loop's defaults.
                    ...(modelSettings.requestTimeoutMs ? { requestTimeoutMs: modelSettings.requestTimeoutMs } : {}),
                    ...(modelSettings.maxRetries !== undefined ? { maxRetries: modelSettings.maxRetries } : {}),
                    generation,
                };
                const runMain = async (text, { hold = false } = {}) => {
                    const meter = usageOf();
                    try {
                        return await runAgent({
                            ...common,
                            system: await systemForRun(),
                            prompt: text,
                            tools: withPauseGate(tools),
                            contextBudgetTokens,
                            selfCheck,
                            ...(taskContract ? { contract: taskContract } : {}),
                            workspaceRoot: WORKSPACE,
                            toolPolicy: hardening.toolPolicy,
                            harness: harnessConfig,
                            questionBudget: hardening.questionBudget,
                            // The "Changed files" list the platform appends to the final answer, from git status.
                            changedFiles: () => listChangedFiles(WORKSPACE, { PATH: process.env.PATH, HOME: process.env.HOME }),
                            explore: exploreTools ? { tools: exploreTools, steps: exploreSettings.steps } : null,
                            reflection,
                            // Set by the controller only for projects that let the agent ask for repositories.
                            canRequestAccess: process.env.AGENT_ACCESS_REQUESTS === '1',
                            // Set by the API: the controller decides on capability requests and runs the task again.
                            canRequestCapability: process.env.AGENT_CAPABILITY_REQUESTS === '1',
                            // Set by the controller for every run: it fetches the context and runs the task again.
                            canRequestContext: process.env.AGENT_CONTEXT_REQUESTS === '1',
                            // Extra comments on the ticket, and the memory / coordination tools: both set by the controller.
                            canComment: process.env.AGENT_COMMENTS === '1',
                            canShare: process.env.AGENT_SHARED === '1',
                            canReportParent: Boolean(process.env.AGENT_PARENT_JOB_ID),
                            // Environment notes and requests ride along with the testing tools.
                            canTestEnvironments: testing.enabled,
                            // The most model calls the run may use (the controller sets it per project); the last one is a wrap-up.
                            maxSteps,
                            // Durable/deterministic loop policy, all optional and off unless the environment turns it on.
                            checkpointDir: hardening.checkpointDir,
                            resume: hardening.resume,
                            deterministic: hardening.deterministic,
                            ...(cassette ? { cassette } : {}),
                            ...(hardening.deterministic ? { clock: () => hardening.frozenAt } : {}),
                            seed: hardening.seed,
                            toolRetry: hardening.toolRetry,
                            ...(hardening.recovery ? { recovery: hardening.recovery } : {}),
                            stop: hardening.stop,
                            budgets: hardening.budgets,
                            steering,
                            cacheLayout: hardening.cacheLayout,
                            parallelTools: hardening.parallelTools,
                            // Fully autonomous jobs are never offered the question tool.
                            autonomous: process.env.AGENT_AUTONOMY === 'autonomous',
                            // Opt-in platform passes, read from the controller's environment.
                            critique: critiqueMode,
                            dryRun: dryRunMode,
                            emit: {
                                // With phases the final text is shown once, after the verifier has had its say.
                                delta: (content) => { if (!hold) emit('chat/delta', { content }); },
                                reasoning: (content) => emit('chat/reasoning', { content }),
                                toolStart: (toolCallId, toolName, input) => {
                                    emit('chat/toolCallStart', { toolCallId, toolName, input });
                                    emit('chat/toolCallReady', { toolCallId, toolName });
                                },
                                toolEnd: (toolCallId, ok, output) => emit('chat/toolCallComplete', { toolCallId, isError: !ok, output }),
                                present: (card) => emit('chat/present', { card }),
                                comment: (comment) => emit('chat/comment', { comment }),
                                remember: (note) => emit('chat/remember', { note }),
                                claim: (claim) => emit('chat/claim', { claim }),
                                message: (message) => emit('chat/message', { message }),
                                parent: (message) => emit('chat/parent-message', { message }),
                                environment: (environment) => emit('chat/environment', { environment }),
                                environmentRequest: (request) => emit('chat/environment-request', { request }),
                                questions: (questions, form) => emit('chat/questions', { questions, ...(form ? { form } : {}) }),
                                // Escalation: `chat/needsHelp` is the dedicated action (a session that maps it reports
                                // `agent.needs_help`); `chat/questions` is what parks the job and shows the question in the
                                // transcript on today's protocol. The card (emit.present) carries the detail either way.
                                needsHelp: (payload) => {
                                    emit('chat/needsHelp', { needsHelp: JSON.parse(redact(JSON.stringify(payload))) });
                                    emit('chat/questions', { questions: [String(payload?.question ?? '').slice(0, 500)] });
                                },
                                // Context compacted, stuck-loop and budget nudges, self-check reminder: small facts for the dashboard.
                                notice: (notice) => emit('chat/notice', { notice: JSON.parse(redact(JSON.stringify(notice))) }),
                                usage: meter.report,
                            },
                        });
                    } finally {
                        meter.done();
                    }
                };
                if (!phases.size) {
                    await runMain(prompt);
                } else {
                    // A read-only toolbox is a fact about the tools, not a request in a prompt.
                    const lookingTools = styleTools(createTools({ root: WORKSPACE, readOnly: true, enabled: ADVISOR_TOOLS }), process.env.AGENT_TOOL_STYLE);
                    const runReadOnly = async (system, text, maxSteps) => {
                        const meter = usageOf();
                        try {
                            const result = await runAgent({
                                ...common,
                                system,
                                prompt: text,
                                tools: lookingTools,
                                reflection: 'off',
                                autonomous: true,
                                maxSteps,
                                emit: { delta() {}, toolStart() {}, toolEnd() {}, usage: meter.report },
                            });
                            return result.summary;
                        } finally {
                            meter.done();
                        }
                    };
                    const outcome = await runPhases({
                        task: prompt,
                        phases,
                        runMain: (text) => runMain(text, { hold: true }),
                        runAdvisor: (text) => runReadOnly(ADVISOR_SYSTEM, text, 25),
                        runVerifier: (text) => runReadOnly(VERIFIER_SYSTEM, text, 30),
                        card: (card) => emit('chat/present', { card }),
                        onProblem: (name, error) => emit('chat/present', { card: { key: name, title: `${name === 'advisor' ? 'Advisor' : 'Verifier'} could not run`, tone: 'warning', body: `The run goes on without it. ${String(error?.message ?? error).slice(0, 300)}` } }),
                    });
                    if (String(outcome.summary ?? '').trim() && !outcome.questions?.length) emit('chat/delta', { content: outcome.summary });
                }
                // A question turn has no final text: the controller shows the questions it just received.
                emit('chat/turnComplete');
            })()
                .catch((error) => emit('chat/turnFailed', { error: String(error?.message ?? error).slice(0, 1000) }))
                .finally(() => {
                    running = null;
                });
        }
        // `chat/toolCallConfirmed` and everything else is ignored: tools never wait for a confirmation (the container is the sandbox).
    });
});

process.on('SIGTERM', () => process.exit(0));
