import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { agentJobStateEnum } from '@/config/drizzle/schema';
import { JobSessionSearchService } from '../services/job-session-search.service';
import { AGENT_ROLES } from '../utils/roles';

const MAX_QUERY = 120;
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;

const one = (value: unknown, max: number): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const text = value.trim();
    return text ? text.slice(0, max) : undefined;
};

/**
 * Bounded search across job events (messages, tool names, errors) for the dashboard's session search. Plain REST,
 * like the other job reads, so the typed oRPC surface stays unchanged.
 */
@Controller('agent-jobs')
export class JobSessionSearchController {
    constructor(private readonly search: JobSessionSearchService) {}

    @Get('search')
    async find(@Query() raw: Record<string, unknown>) {
        const query = one(raw.query, MAX_QUERY);
        if (!query || query.length < 2) throw new BadRequestException('query must be at least 2 characters');
        const state = one(raw.state, 40);
        if (state && !(agentJobStateEnum.enumValues as readonly string[]).includes(state)) throw new BadRequestException('Unknown job state');
        const role = one(raw.role, 40);
        if (role && !(AGENT_ROLES as readonly string[]).includes(role)) throw new BadRequestException('Unknown job role');
        const requested = Number(raw.limit ?? DEFAULT_LIMIT);
        const limit = Number.isFinite(requested) ? Math.min(MAX_LIMIT, Math.max(1, Math.trunc(requested))) : DEFAULT_LIMIT;
        return await this.search.search({ query, repositoryFullName: one(raw.repositoryFullName, 300), role, state, limit });
    }
}
