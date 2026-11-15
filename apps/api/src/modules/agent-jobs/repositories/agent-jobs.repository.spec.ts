import { describe, expect, it, vi } from 'vitest';
import { agentJobs } from '@/config/drizzle/schema';
import { AgentJobsRepository } from './agent-jobs.repository';

/** Collect the string fragments of a drizzle SQL expression (desc/asc direction lives there). */
function sqlText(node: any): string {
    if (!node || typeof node !== 'object') return '';
    const own = Array.isArray(node.queryChunks) ? node.queryChunks : [];
    return own
        .map((chunk: any) => (Array.isArray(chunk?.value) ? chunk.value.join('') : ''))
        .join(' ');
}

/** Does a drizzle condition evaluate a given column anywhere? */
function mentions(node: any, column: unknown): boolean {
    if (!node || typeof node !== 'object') return false;
    if (node === column) return true;
    if (!Array.isArray(node.queryChunks)) return false;
    return node.queryChunks.some((chunk: any) => mentions(chunk, column));
}

function createRepository() {
    const captured: { where?: any; orderBy?: any[] } = {};
    const limit = vi.fn().mockResolvedValue([]);
    const orderBy = vi.fn((...args: any[]) => {
        captured.orderBy = args;
        return { limit };
    });
    const where = vi.fn((condition: any) => {
        captured.where = condition;
        return { orderBy };
    });
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    const repository = new AgentJobsRepository({ db: { select } } as never);
    return { repository, captured, select, from, where, orderBy, limit };
}

describe('AgentJobsRepository.listClaimable', () => {
    it('orders by priority DESC, then createdAt ASC', async () => {
        const { repository, captured, orderBy, limit } = createRepository();
        await repository.listClaimable(20);

        expect(orderBy).toHaveBeenCalledTimes(1);
        expect(captured.orderBy).toHaveLength(2);
        expect(mentions(captured.orderBy![0], agentJobs.priority)).toBe(true);
        expect(sqlText(captured.orderBy![0])).toContain('desc');
        expect(mentions(captured.orderBy![1], agentJobs.createdAt)).toBe(true);
        expect(sqlText(captured.orderBy![1])).toContain('asc');
        expect(limit).toHaveBeenCalledWith(20);
    });

    it('only claims QUEUED jobs that are not paused', async () => {
        const { repository, captured } = createRepository();
        await repository.listClaimable(20);

        expect(mentions(captured.where, agentJobs.state)).toBe(true);
        expect(mentions(captured.where, agentJobs.paused)).toBe(true);
    });
});
