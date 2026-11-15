#!/usr/bin/env bun
/**
 * Human-friendly CLI for the Agent Platform API. Uses the dependency-free SDK in packages/agent-sdk.
 *
 *   bun apps/api/scripts/agent-cli.ts jobs list --json
 *   bun apps/api/scripts/agent-cli.ts jobs watch <jobId>
 *
 * Exit codes: 0 ok, 1 request/runtime failure, 2 usage error, 3 auth failure.
 */
import {
    AgentApiError,
    AgentSdk,
    parseCli,
    UsageError,
    USAGE,
    type AgentJobDetail,
    type AgentJobSummary,
    type AssistantMessage,
    type AssistantThread,
    type CliCommand,
    type CreateAgentJobInput,
} from '../../../packages/agent-sdk/src/index';

const EXIT = { ok: 0, failure: 1, usage: 2, auth: 3 } as const;

async function readJsonFile(file: string): Promise<Record<string, unknown>> {
    const text = file === '-' ? await Bun.stdin.text() : await Bun.file(file).text();
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch (error) {
        throw new UsageError(`--file ${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new UsageError(`--file ${file} must contain a JSON object`);
    return value as Record<string, unknown>;
}

function jobLine(job: AgentJobSummary): string {
    const suffix = job.paused ? ' (paused)' : '';
    const title = job.issueTitle ? `  ${job.issueTitle}` : '';
    return `${job.id}  ${job.state}${suffix}  ${job.repositoryFullName}#${job.issueNumber}${title}`;
}

function printJob(job: AgentJobDetail | AgentJobSummary): void {
    console.log(jobLine(job));
    console.log(`  trigger: ${job.trigger}  role: ${job.role}  attempts: ${job.attempts}/${job.maxAttempts}`);
    if (job.startedAt || job.finishedAt) console.log(`  started: ${job.startedAt ?? '-'}  finished: ${job.finishedAt ?? '-'}`);
    if ('resultSummary' in job && job.resultSummary) console.log(`\n${job.resultSummary}`);
}

function printThread(thread: AssistantThread): void {
    console.log(`${thread.conversation.id}  ${thread.conversation.title}${thread.conversation.busy ? '  (working)' : ''}`);
    for (const message of thread.messages) printMessage(message);
}

function printMessage(message: AssistantMessage): void {
    const body = message.content.trim();
    if (!body && !message.toolName) return;
    const label = message.role === 'tool' ? `tool:${message.toolName ?? 'unknown'}` : message.role;
    console.log(`\n[${label}] ${body}`);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const timer = setTimeout(done, ms);
        function done(): void {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
        }
        signal.addEventListener('abort', done, { once: true });
    });
}

async function streamJobEvents(sdk: AgentSdk, jobId: string, afterSeq: number | undefined, json: boolean): Promise<void> {
    const controller = new AbortController();
    const onSigint = (): void => controller.abort();
    process.once('SIGINT', onSigint);
    try {
        await sdk.subscribeJobEvents(jobId, {
            afterSeq,
            signal: controller.signal,
            onEvent: (event) => {
                if (json) {
                    console.log(JSON.stringify(event));
                    return;
                }
                const message = event.message ? `  ${event.message}` : '';
                console.log(`${String(event.seq).padStart(6)}  ${event.level.padEnd(5)}  ${event.type}${message}`);
            },
            onError: (error, attempt) => {
                if (!json) console.error(`stream error (attempt ${attempt}): ${error.message}; reconnecting`);
            },
        });
    } finally {
        process.removeListener('SIGINT', onSigint);
    }
}

async function watchAssistant(sdk: AgentSdk, conversationId: string, intervalMs: number, json: boolean): Promise<void> {
    const controller = new AbortController();
    const onSigint = (): void => controller.abort();
    process.once('SIGINT', onSigint);
    try {
        const first = await sdk.assistant.messages(conversationId, controller.signal);
        const seen = new Set(first.messages.map((message) => message.id));
        if (json) console.log(JSON.stringify(first));
        else printThread(first);
        if (!first.conversation.busy) return;

        while (!controller.signal.aborted) {
            await sleep(intervalMs, controller.signal);
            if (controller.signal.aborted) return;
            const thread = await sdk.assistant.messages(conversationId, controller.signal);
            for (const message of thread.messages) {
                if (seen.has(message.id)) continue;
                seen.add(message.id);
                console.log(json ? JSON.stringify(message) : '');
                if (!json) printMessage(message);
            }
            if (!thread.conversation.busy) return;
        }
    } catch (error) {
        if (controller.signal.aborted) return;
        throw error;
    } finally {
        process.removeListener('SIGINT', onSigint);
    }
}

async function run(sdk: AgentSdk, command: CliCommand, json: boolean): Promise<void> {
    switch (command.group) {
        case 'help':
            console.log(USAGE);
            return;

        case 'jobs': {
            switch (command.action) {
                case 'list': {
                    const result = await sdk.jobs.list({
                        state: command.state,
                        repositoryFullName: command.repository,
                        query: command.query,
                        limit: command.limit,
                        offset: command.offset,
                    });
                    if (json) console.log(JSON.stringify(result));
                    else if (result.jobs.length === 0) console.log(`No jobs (total ${result.total}).`);
                    else {
                        for (const job of result.jobs) console.log(jobLine(job));
                        console.log(`\n${result.jobs.length} of ${result.total} jobs (offset ${result.offset}, hasMore ${result.hasMore})`);
                    }
                    return;
                }
                case 'get': {
                    const { job } = await sdk.jobs.get(command.jobId);
                    if (json) console.log(JSON.stringify({ job }));
                    else printJob(job);
                    return;
                }
                case 'create': {
                    const input = (await readJsonFile(command.file)) as unknown as CreateAgentJobInput;
                    const result = await sdk.jobs.create(input);
                    if (json) console.log(JSON.stringify(result));
                    else console.log(`${result.created ? 'Created' : 'Existing'} job ${result.job.id} (${result.job.state})`);
                    return;
                }
                case 'watch':
                    await streamJobEvents(sdk, command.jobId, command.afterSeq, json);
                    return;
                case 'steer': {
                    const { job } = await sdk.jobs.steer(command.jobId, command.text);
                    if (json) console.log(JSON.stringify({ job }));
                    else console.log(`Sent to ${job.id} (${job.state})`);
                    return;
                }
                case 'pause': {
                    const { job } = await sdk.jobs.pause(command.jobId, command.reason);
                    if (json) console.log(JSON.stringify({ job }));
                    else console.log(`Paused ${job.id} (${job.state})${command.reason ? `: ${command.reason}` : ''}`);
                    return;
                }
                case 'resume': {
                    const { job } = await sdk.jobs.resume(command.jobId);
                    if (json) console.log(JSON.stringify({ job }));
                    else console.log(`Resumed ${job.id} (${job.state})`);
                    return;
                }
                case 'priority': {
                    const { job } = await sdk.jobs.setPriority(command.jobId, command.priority);
                    if (json) console.log(JSON.stringify({ job }));
                    else console.log(`Priority of ${job.id} is now ${job.priority ?? command.priority} (${job.state})`);
                    return;
                }
                case 'replay': {
                    const result = await sdk.jobs.replay(command.jobId, command.note);
                    if (json) console.log(JSON.stringify(result));
                    else console.log(`${result.created ? 'Started' : 'Existing'} replay ${result.job.id} (${result.job.state})`);
                    return;
                }
            }
            return;
        }

        case 'docs': {
            switch (command.action) {
                case 'list': {
                    const result = await sdk.documents.list({ kind: command.kind, scope: command.scope });
                    if (json) console.log(JSON.stringify(result));
                    else if (result.documents.length === 0) console.log('No documents.');
                    else for (const doc of result.documents) console.log(`${doc.kind}/${doc.scope}/${doc.key}  v${doc.version}  ${doc.updatedAt}`);
                    return;
                }
                case 'get': {
                    const result = await sdk.documents.get({ kind: command.kind, key: command.key, scope: command.scope, version: command.version });
                    if (json) console.log(JSON.stringify(result));
                    else {
                        console.log(`${result.document.kind}/${result.document.scope}/${result.document.key}  v${result.document.version}`);
                        console.log(JSON.stringify(result.document.data, null, 2));
                    }
                    return;
                }
                case 'put': {
                    const data = await readJsonFile(command.file);
                    const result = await sdk.documents.put({ kind: command.kind, key: command.key, scope: command.scope, data });
                    if (json) console.log(JSON.stringify(result));
                    else console.log(`Stored ${result.document.kind}/${result.document.scope}/${result.document.key} as v${result.document.version}`);
                    return;
                }
                case 'versions': {
                    const result = await sdk.documents.versions({ kind: command.kind, key: command.key, scope: command.scope });
                    if (json) console.log(JSON.stringify(result));
                    else for (const doc of result.documents) console.log(`v${doc.version}  ${doc.createdAt}  ${doc.createdBy ?? '-'}`);
                    return;
                }
                case 'remove': {
                    const result = await sdk.documents.remove({ kind: command.kind, key: command.key, scope: command.scope });
                    if (json) console.log(JSON.stringify(result));
                    else console.log(`Removed ${result.removed} version(s).`);
                    return;
                }
            }
            return;
        }

        case 'assistant': {
            switch (command.action) {
                case 'send': {
                    const thread = await sdk.assistant.send({ text: command.text, conversationId: command.conversationId, scope: command.scope });
                    if (json) console.log(JSON.stringify(thread));
                    else printThread(thread);
                    return;
                }
                case 'watch':
                    await watchAssistant(sdk, command.conversationId, command.intervalMs, json);
                    return;
                case 'branch': {
                    const thread = await sdk.assistant.branch(command.messageId, command.title);
                    if (json) console.log(JSON.stringify(thread));
                    else {
                        console.log(`${thread.conversation.id}  ${thread.conversation.title}  (${thread.messages.length} messages)`);
                    }
                    return;
                }
            }
            return;
        }
    }
}

function handleError(error: unknown): never {
    if (error instanceof UsageError) {
        console.error(`error: ${error.message}\n\n${USAGE}`);
        process.exit(EXIT.usage);
    }
    if (error instanceof AgentApiError) {
        console.error(`error: ${error.describe()}`);
        process.exit(error.status === 401 || error.status === 403 ? EXIT.auth : EXIT.failure);
    }
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(EXIT.failure);
}

async function main(): Promise<void> {
    const parsed = parseCli(Bun.argv.slice(2), process.env);
    const sdk = new AgentSdk({ baseUrl: parsed.global.baseUrl, token: parsed.global.token });
    await run(sdk, parsed.command, parsed.global.json);
}

main()
    .then(() => {
        process.exitCode = EXIT.ok;
    })
    .catch(handleError);
