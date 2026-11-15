import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AgentCheckpointsService } from './agent-checkpoints.service';

describe('AgentCheckpointsService', () => {
    it('stores metadata for a step', async () => {
        const repository = { create: vi.fn().mockResolvedValue({ id: 'c1', jobId: 'job-1', step: 2, state: { files: 3 }, createdAt: new Date() }), listForJob: vi.fn() };
        const service = new AgentCheckpointsService(repository as never);

        const checkpoint = await service.record('job-1', 2, { files: 3 });

        expect(repository.create).toHaveBeenCalledWith({ jobId: 'job-1', step: 2, state: { files: 3 } });
        expect(checkpoint.step).toBe(2);
    });

    it('refuses a nonsense step', async () => {
        const repository = { create: vi.fn(), listForJob: vi.fn() };
        const service = new AgentCheckpointsService(repository as never);
        await expect(service.record('job-1', -1)).rejects.toBeInstanceOf(BadRequestException);
        expect(repository.create).not.toHaveBeenCalled();
    });

    it('lists what was recorded', async () => {
        const rows = [{ id: 'c1', jobId: 'job-1', step: 1, state: {}, createdAt: new Date() }];
        const repository = { create: vi.fn(), listForJob: vi.fn().mockResolvedValue(rows) };
        const service = new AgentCheckpointsService(repository as never);
        await expect(service.list('job-1')).resolves.toEqual(rows);
    });
});
