import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Public } from '@/core/auth/decorators';
import { DatabaseService } from '@/core/database/database.service';

/** Liveness for Docker, plus the one dependency no job can work without. */
@Controller()
export class HealthController {
    constructor(private readonly database: DatabaseService) {}

    @Public()
    @Get('health')
    async health() {
        const startedAt = Date.now();
        let database: { ok: boolean; latencyMs: number; error?: string } = { ok: true, latencyMs: 0 };
        try {
            await this.database.db.execute(sql`select 1`);
            database = { ok: true, latencyMs: Date.now() - startedAt };
        } catch (error) {
            database = { ok: false, latencyMs: Date.now() - startedAt, error: error instanceof Error ? error.message : 'unreachable' };
        }
        const payload = { service: 'agent-platform-api', timestamp: new Date().toISOString(), database };
        // A green health check while the database is gone would only hide the real failure.
        if (!database.ok) throw new ServiceUnavailableException({ status: 'degraded', ...payload });
        return { status: 'ok', ...payload };
    }
}
