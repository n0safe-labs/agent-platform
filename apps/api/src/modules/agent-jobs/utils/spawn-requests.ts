import { z } from 'zod';
import { SCOPE_PATTERN } from './access-requests';

/**
 * Structured sub-agent / issue requests emitted by an agent in its final output.
 *
 * The agent holds no credentials, so it can only ASK. The controller parses this
 * block, treats it as untrusted, validates it strictly and performs the GitHub
 * actions itself under the repository's policy (scope, createIssues,
 * createSubAgents, maxSubAgents).
 *
 * Format (a fenced block anywhere in the final answer):
 *
 *     ```agent-spawn
 *     {"requests":[{"repository":"owner/name","title":"...","body":"...","role":"issue_solver"}]}
 *     ```
 */
export const MAX_SPAWN_REQUESTS_PARSED = 20;

const spawnRequestSchema = z.object({
    /** Defaults to the job's own repository. */
    /** Where the follow-up item goes: a repository (`owner/name`, `group/sub/project`) or a project key (`PROJ`). Defaults to the job's own scope. */
    repository: z.string().regex(SCOPE_PATTERN).optional(),
    /** The platform it lives on, when not the job's own (needs a platform link that allows it). */
    platform: z.string().trim().max(64).regex(/^[a-z][a-z0-9-]*$/).optional(),
    title: z.string().trim().min(3).max(200),
    body: z.string().max(5000).default(''),
    role: z.enum(['issue_solver', 'code_reviewer', 'issue_triage']).optional(),
});

const spawnBlockSchema = z.object({ requests: z.array(z.unknown()).max(MAX_SPAWN_REQUESTS_PARSED) });

export type SpawnRequest = z.infer<typeof spawnRequestSchema>;

export interface ParsedSpawnRequests {
    requests: SpawnRequest[];
    /** Human-readable reasons for anything ignored (never silently dropped). */
    problems: string[];
}

const FENCE = /```agent-spawn[ \t]*\r?\n([\s\S]*?)```/g;

export function parseSpawnRequests(output: string | null | undefined): ParsedSpawnRequests {
    const result: ParsedSpawnRequests = { requests: [], problems: [] };
    if (!output) return result;

    for (const match of output.matchAll(FENCE)) {
        let json: unknown;
        try {
            json = JSON.parse(match[1]);
        } catch {
            result.problems.push('agent-spawn block is not valid JSON');
            continue;
        }
        const block = spawnBlockSchema.safeParse(json);
        if (!block.success) {
            result.problems.push('agent-spawn block has an invalid shape or too many requests');
            continue;
        }
        block.data.requests.forEach((raw, index) => {
            const parsed = spawnRequestSchema.safeParse(raw);
            if (parsed.success) result.requests.push(parsed.data);
            else result.problems.push(`request #${index + 1} is invalid: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
        });
    }
    return result;
}

/** Remove spawn blocks so they are not echoed into public comments verbatim. */
export function stripSpawnBlocks(output: string): string {
    return output.replace(FENCE, '').trim();
}
