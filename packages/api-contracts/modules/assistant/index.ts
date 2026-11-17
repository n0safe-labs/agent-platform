import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentJobEventSchema } from '../agent-jobs/schemas';

/**
 * Talk to an assistant in plain words: "review the pr 103 of N0SAFE/deployer", "test the checkout of <app> on staging with real
 * API calls". The assistant looks things up, asks when something is unclear, and starts reviews, tests and investigations on
 * the person's behalf with the person's rights. It never does anything the same person could not do from the dashboard.
 * Routes: /assistant/*
 */
export const assistantActionSchema = z.object({
    /** What happened because of this message. */
    kind: z.enum(['job_started', 'message_sent', 'environment_saved', 'memory_saved', 'lookup']),
    label: z.string(),
    jobId: z.string().nullable(),
    /** Dashboard address of the result, when there is one. */
    href: z.string().nullable(),
});

/**
 * What a tool found or did, in a shape the dashboard can draw as a card instead of text. The assistant's tools fill these in;
 * nothing here holds a secret (URLs have credentials stripped, fact values that look secret are masked).
 */
const pullRequestItemSchema = z.object({
    number: z.number(),
    title: z.string(),
    author: z.string(),
    state: z.enum(['open', 'closed', 'merged']),
    draft: z.boolean(),
    updatedAt: z.string(),
    url: z.string(),
    headRef: z.string(),
    baseRef: z.string(),
    checks: z.enum(['success', 'failure', 'pending', 'none']).nullable(),
    labels: z.array(z.string()),
});

/**
 * "Start a review of N0SAFE/deployer#112?": shown with Confirm and Cancel. The assistant proposes when it had to infer something
 * (the latest PR, a project from a loose name) or when the work is costly; confirming runs exactly the stored request.
 */
const proposalCardSchema = z.object({
    type: z.literal('proposal'),
    /** `review`, `test`, `investigate`, `message`, `save` or `other`. */
    kind: z.string(),
    title: z.string(),
    summary: z.string(),
    details: z.array(z.object({ label: z.string(), value: z.string() })),
    status: z.enum(['pending', 'confirmed', 'cancelled', 'failed']),
    /** Set once confirmed and the work started. */
    jobId: z.string().nullable(),
    /** Why it did not run, when `failed`. */
    error: z.string().nullable(),
});

/** What a job draft may do. The card says "harness" because that is what the person picks for the job. */
export const JOB_DRAFT_HARNESSES = ['review', 'test', 'investigate'] as const;

export const assistantJobDraftSchema = z.object({
    repository: z.string().trim().min(3).max(300).regex(/^(?:[\w.-]+:)?[\w.-]+\/[\w.-]+$/, 'Use owner/name, or a platform:owner/name'),
    title: z.string().trim().min(3).max(160),
    prompt: z.string().trim().min(1).max(5000),
    harness: z.enum(JOB_DRAFT_HARNESSES),
});
export type AssistantJobDraft = z.infer<typeof assistantJobDraftSchema>;

/** Field-by-field reason a draft cannot be created; empty when it can. */
export function jobDraftErrors(value: unknown): Record<string, string> {
    const parsed = assistantJobDraftSchema.safeParse(value);
    if (parsed.success) return {};
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
        const field = String(issue.path[0] ?? 'form');
        if (!errors[field]) errors[field] = issue.message;
    }
    return errors;
}

/** The draft with its fields trimmed, or the errors that stop it; what the card and the server both use. */
export function validateJobDraft(value: unknown): { ok: true; draft: AssistantJobDraft } | { ok: false; errors: Record<string, string> } {
    const parsed = assistantJobDraftSchema.safeParse(value);
    return parsed.success ? { ok: true, draft: parsed.data } : { ok: false, errors: jobDraftErrors(value) };
}

const jobCardSchema = z.object({
    id: z.string(),
    title: z.string(),
    state: z.string(),
    role: z.string(),
    href: z.string(),
    /** First lines of the result, when the job has finished. */
    summary: z.string().nullable(),
    repository: z.string().nullable(),
});

export const assistantCardSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('projects'), query: z.string(), items: z.array(z.object({ label: z.string(), scope: z.string().nullable(), platform: z.string().nullable(), repository: z.string().nullable(), note: z.string().nullable() })) }),
    z.object({
        type: z.literal('environments'),
        items: z.array(
            z.object({
                name: z.string(),
                kind: z.string(),
                status: z.string(),
                protected: z.boolean(),
                urls: z.array(z.object({ label: z.string(), url: z.string() })),
                facts: z.array(z.object({ key: z.string(), value: z.string() })),
                lastResult: z.string(),
            }),
        ),
    }),
    z.object({ type: z.literal('job'), job: jobCardSchema, /** `review`, `test`, `investigate` or `message` for a job that was only looked up. */ intent: z.string() }),
    z.object({ type: z.literal('jobs'), items: z.array(jobCardSchema) }),
    z.object({ type: z.literal('knowledge'), query: z.string(), hits: z.array(z.object({ title: z.string(), source: z.string(), url: z.string().nullable(), snippet: z.string() })) }),
    z.object({ type: z.literal('saved'), what: z.enum(['environment', 'memory', 'message']), title: z.string(), detail: z.string() }),
    z.object({ type: z.literal('refused'), reason: z.string() }),
    z.object({ type: z.literal('pull_requests'), repository: z.string(), state: z.string(), items: z.array(pullRequestItemSchema) }),
    z.object({ type: z.literal('pull_request'), repository: z.string(), item: pullRequestItemSchema, body: z.string(), additions: z.number().nullable(), deletions: z.number().nullable(), changedFiles: z.number().nullable(), mergeable: z.boolean().nullable(), reviewers: z.array(z.string()) }),
    z.object({ type: z.literal('commits'), repository: z.string(), ref: z.string(), items: z.array(z.object({ sha: z.string(), message: z.string(), author: z.string(), date: z.string(), url: z.string() })) }),
    z.object({ type: z.literal('releases'), repository: z.string(), items: z.array(z.object({ tag: z.string(), name: z.string(), date: z.string(), prerelease: z.boolean(), url: z.string() })) }),
    z.object({ type: z.literal('checks'), repository: z.string(), ref: z.string(), state: z.enum(['success', 'failure', 'pending', 'none']), items: z.array(z.object({ name: z.string(), status: z.enum(['success', 'failure', 'pending', 'skipped']), url: z.string().nullable(), summary: z.string().nullable() })) }),
    z.object({ type: z.literal('inbox'), items: z.array(z.object({ kind: z.enum(['repository_access', 'capability', 'person', 'environment']), title: z.string(), detail: z.string(), href: z.string() })) }),
    z.object({ type: z.literal('stats'), title: z.string(), items: z.array(z.object({ label: z.string(), value: z.string(), hint: z.string().nullable() })) }),
    /** A job the assistant drafted: the person edits it in place, then confirms; nothing runs before that. */
    z.object({
        type: z.literal('job_draft'),
        repository: z.string(),
        title: z.string(),
        prompt: z.string(),
        harness: z.enum(JOB_DRAFT_HARNESSES),
        status: z.enum(['pending', 'created', 'failed']),
        jobId: z.string().nullable(),
        error: z.string().nullable(),
    }),
    /** Something the assistant wants a person to confirm before it does it. */
    proposalCardSchema,
]);
export type AssistantCard = z.infer<typeof assistantCardSchema>;

/** One tool call, as the thread shows it. */
export const assistantToolSchema = z.object({
    name: z.string(),
    /** Plain-language label of what it did: “Looked up projects matching “deployer””. */
    label: z.string(),
    status: z.enum(['running', 'ok', 'error']),
    /** The arguments it was called with, trimmed and without anything secret. */
    args: z.record(z.string(), z.unknown()),
    ms: z.number().nullable(),
    card: assistantCardSchema.nullable(),
    /** The error text when it failed. */
    error: z.string().nullable(),
});
export type AssistantTool = z.infer<typeof assistantToolSchema>;

export const assistantMessageSchema = z.object({
    id: z.string(),
    conversationId: z.string(),
    role: z.enum(['user', 'assistant', 'tool']),
    content: z.string(),
    /** For tool messages: which tool, and a one-line summary of what it did (never raw secrets). */
    toolName: z.string().nullable(),
    /** For tool messages: the call, its status and the card to draw. */
    tool: assistantToolSchema.nullable(),
    actions: z.array(assistantActionSchema),
    /** Short follow-ups the person may want next (chips under the reply). */
    suggestions: z.array(z.string()),
    /** The person's thumbs on an assistant message. */
    feedback: z.enum(['up', 'down']).nullable(),
    /** Why the thumb was given, when the person said. */
    feedbackReason: z.string().nullable(),
    createdAt: z.string(),
});

export const assistantConversationSchema = z.object({
    id: z.string(),
    title: z.string(),
    /** `<platform>:<project>` the conversation is about, if the person picked one. */
    scope: z.string().nullable(),
    messageCount: z.number(),
    /** The assistant is still working on the last message (poll `messages` until it is false). */
    busy: z.boolean(),
    pinned: z.boolean(),
    updatedAt: z.string(),
});

/** One matching message across the person's own conversations. */
export const assistantSearchHitSchema = z.object({
    conversationId: z.string(),
    conversationTitle: z.string(),
    messageId: z.string(),
    role: z.enum(['user', 'assistant']),
    snippet: z.string(),
    createdAt: z.string(),
});

export const assistantStatusSchema = z.object({
    ready: z.boolean(),
    /** Why not, in words an operator can act on. */
    reason: z.string().nullable(),
    provider: z.string().nullable(),
    model: z.string().nullable(),
});

/** A job the assistant owns inside this conversation: shown, messageable and answerable from the chat. */
export const assistantAgentSchema = z.object({
    /** The sub-agent's own id. It is not a job: nothing in the assistant UI links to job pages. */
    id: z.string(),
    title: z.string(),
    state: z.string(),
    role: z.string(),
    repository: z.string().nullable(),
    project: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    /** What it did last, for a live card. */
    lastActivity: z.object({ type: z.string(), message: z.string().nullable(), at: z.string() }).nullable(),
    /** The question it is blocked on, when it is waiting for a person. */
    question: z.string().nullable(),
    /** The first lines of its answer once it is done. */
    summary: z.string().nullable(),
    /** Tokens the job reported, when its host did; null means "not reported", not zero. */
    usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), calls: z.number() }).nullable(),
});

export const assistantContract = oc.tag('Assistant').prefix('/assistant').router({
    status: oc
        .route({ method: 'GET', path: '/status', summary: 'Whether an AI provider that can chat is available' })
        .input(z.object({}))
        .output(assistantStatusSchema),
    conversations: oc
        .route({ method: 'GET', path: '/conversations', summary: 'The person’s conversations' })
        .input(z.object({}))
        .output(z.object({ conversations: z.array(assistantConversationSchema) })),
    search: oc
        .route({ method: 'GET', path: '/search', summary: 'Search the text of the person’s own conversations' })
        .input(z.object({ query: z.string().trim().min(2).max(120), limit: z.coerce.number().int().min(1).max(30).default(10) }))
        .output(z.object({ hits: z.array(assistantSearchHitSchema) })),
    messages: oc
        .route({ method: 'GET', path: '/messages', summary: 'The messages of one conversation' })
        .input(z.object({ conversationId: z.string() }))
        .output(z.object({ conversation: assistantConversationSchema, messages: z.array(assistantMessageSchema) })),
    send: oc
        .route({ method: 'POST', path: '/send', summary: 'Say something. Returns at once with your message; the assistant works in the background and its steps appear in `messages`' })
        .input(
            z.object({
                /** Omit to start a new conversation. */
                conversationId: z.string().optional(),
                text: z.string().trim().min(1).max(8000),
                /** Start the conversation about this project (`<platform>:<project>`). */
                scope: z.string().max(300).optional(),
                /** A provider/model/harness picked for this conversation; the server falls back to its own when it cannot honour them. */
                provider: z.string().trim().max(120).optional(),
                model: z.string().trim().max(200).optional(),
                harness: z.string().trim().max(200).optional(),
                /** Let the assistant decide when to start sub-agents for this message; absent keeps the existing behaviour. */
                autoAgents: z.boolean().optional(),
                /** Answer with a plan to approve instead of acting. */
                planMode: z.boolean().optional(),
            }),
        )
        .output(z.object({ conversation: assistantConversationSchema, messages: z.array(assistantMessageSchema) })),
    stop: oc
        .route({ method: 'POST', path: '/stop', summary: 'Stop the assistant while it is working' })
        .input(z.object({ conversationId: z.string() }))
        .output(z.object({ stopped: z.boolean() })),
    rename: oc
        .route({ method: 'POST', path: '/rename', summary: 'Rename a conversation' })
        .input(z.object({ conversationId: z.string(), title: z.string().trim().min(1).max(120) }))
        .output(z.object({ conversation: assistantConversationSchema })),
    pin: oc
        .route({ method: 'POST', path: '/pin', summary: 'Pin or unpin a conversation' })
        .input(z.object({ conversationId: z.string(), pinned: z.boolean() }))
        .output(z.object({ conversation: assistantConversationSchema })),
    feedback: oc
        .route({ method: 'POST', path: '/feedback', summary: 'Thumbs up or down on an assistant message, with an optional reason (or clear it)' })
        .input(z.object({ messageId: z.string(), value: z.enum(['up', 'down']).nullable(), reason: z.string().trim().max(500).optional() }))
        .output(z.object({ ok: z.boolean() })),
    regenerate: oc
        .route({ method: 'POST', path: '/regenerate', summary: 'Answer the last message again, possibly with another model; keep the original answer in its own conversation' })
        .input(
            z.object({
                conversationId: z.string(),
                provider: z.string().trim().max(120).optional(),
                model: z.string().trim().max(200).optional(),
                /** Answer in a copy of the conversation so the original answer stays as it was. */
                keepOriginal: z.boolean().default(false),
            }),
        )
        .output(z.object({ conversation: assistantConversationSchema, messages: z.array(assistantMessageSchema) })),
    edit: oc
        .route({ method: 'POST', path: '/edit', summary: 'Change one of your messages: everything after it is dropped and the assistant answers again' })
        .input(z.object({ messageId: z.string(), text: z.string().trim().min(1).max(8000) }))
        .output(z.object({ conversation: assistantConversationSchema, messages: z.array(assistantMessageSchema) })),
    branch: oc
        .route({ method: 'POST', path: '/branch', summary: 'Start a new conversation that keeps the messages up to one of yours' })
        .input(z.object({ messageId: z.string(), title: z.string().trim().min(1).max(120).optional() }))
        .output(z.object({ conversation: assistantConversationSchema, messages: z.array(assistantMessageSchema) })),
    decide: oc
        .route({ method: 'POST', path: '/decide', summary: 'Confirm or cancel something the assistant proposed' })
        .input(z.object({ messageId: z.string(), decision: z.enum(['confirm', 'cancel']) }))
        .output(z.object({ conversation: assistantConversationSchema, messages: z.array(assistantMessageSchema) })),
    agents: oc
        .route({ method: 'GET', path: '/agents', summary: 'The sub-agents working inside this conversation' })
        .input(z.object({ conversationId: z.string() }))
        .output(z.object({ agents: z.array(assistantAgentSchema) })),
    startAgent: oc
        .route({ method: 'POST', path: '/agents/start', summary: 'Start a sub-agent that works inside this conversation' })
        .input(
            z.object({
                conversationId: z.string(),
                instruction: z.string().trim().min(1).max(6000),
                title: z.string().trim().min(3).max(160).optional(),
                project: z.string().trim().max(300).optional(),
                repository: z.string().trim().max(300).optional(),
            }),
        )
        .output(z.object({ agent: assistantAgentSchema })),
    agentTranscript: oc
        .route({ method: 'GET', path: '/agents/transcript', summary: 'What a sub-agent has done so far, as events the chat can render inline' })
        .input(z.object({ conversationId: z.string(), agentId: z.string(), limit: z.coerce.number().int().min(1).max(500).default(300) }))
        .output(z.object({ events: z.array(agentJobEventSchema) })),
    messageAgent: oc
        .route({ method: 'POST', path: '/agents/message', summary: 'Send a new instruction to a running sub-agent' })
        .input(z.object({ conversationId: z.string(), agentId: z.string(), text: z.string().trim().min(1).max(4000) }))
        .output(z.object({ agent: assistantAgentSchema })),
    answerAgent: oc
        .route({ method: 'POST', path: '/agents/answer', summary: 'Answer a question a sub-agent asked' })
        .input(z.object({ conversationId: z.string(), agentId: z.string(), answer: z.string().trim().min(1).max(4000) }))
        .output(z.object({ agent: assistantAgentSchema })),
    stopAgent: oc
        .route({ method: 'POST', path: '/agents/stop', summary: 'Stop a sub-agent' })
        .input(z.object({ conversationId: z.string(), agentId: z.string(), reason: z.string().max(500).optional() }))
        .output(z.object({ ok: z.boolean() })),
    createJobDraft: oc
        .route({ method: 'POST', path: '/job-draft', summary: 'Create the job of an editable draft, with the fields as the person left them' })
        .input(z.object({ messageId: z.string() }).and(assistantJobDraftSchema))
        .output(z.object({ conversation: assistantConversationSchema, messages: z.array(assistantMessageSchema) })),
    importSnapshot: oc
        .route({ method: 'POST', path: '/import', summary: 'Copy a shared conversation into the person’s own conversations' })
        .input(
            z.object({
                title: z.string().trim().min(1).max(160),
                scope: z.string().trim().max(300).optional(),
                messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20000) })).min(1).max(100),
            }),
        )
        .output(z.object({ conversation: assistantConversationSchema, messages: z.array(assistantMessageSchema) })),
    exportMarkdown: oc
        .route({ method: 'GET', path: '/export', summary: 'The conversation as a markdown document' })
        .input(z.object({ conversationId: z.string() }))
        .output(z.object({ filename: z.string(), markdown: z.string() })),
    exportShare: oc
        .route({ method: 'GET', path: '/export-share', summary: 'A redacted markdown copy safe to hand to someone else' })
        .input(z.object({ conversationId: z.string(), includeToolCalls: z.boolean().default(false) }))
        .output(z.object({ filename: z.string(), markdown: z.string(), redactions: z.number() })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Delete a conversation' })
        .input(z.object({ conversationId: z.string() }))
        .output(z.object({ removed: z.boolean() })),
});
