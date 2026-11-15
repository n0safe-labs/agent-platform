import { Injectable } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentGithubApps, agentGithubInstallations, agentGithubRepositories } from '@/config/drizzle/schema';
import type { NewAgentGithubApp } from '@/config/drizzle/schema';

export type GithubApp = typeof agentGithubApps.$inferSelect;
export type GithubInstallation = typeof agentGithubInstallations.$inferSelect;
export type GithubRepository = typeof agentGithubRepositories.$inferSelect;

@Injectable()
export class GithubAppsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    /** The platform runs a single app; the most recent row wins. */
    async findCurrent(): Promise<GithubApp | null> {
        const [row] = await this.db.select().from(agentGithubApps).orderBy(desc(agentGithubApps.updatedAt)).limit(1);
        return row ?? null;
    }

    async setAssignee(id: string, assignee: { login: string; githubId: number } | null): Promise<GithubApp | null> {
        const [row] = await this.db
            .update(agentGithubApps)
            .set({ assigneeLogin: assignee?.login ?? null, assigneeGithubId: assignee?.githubId ?? null, updatedAt: new Date() })
            .where(eq(agentGithubApps.id, id))
            .returning();
        return row ?? null;
    }

    /** Replace just the private key (rotation); everything else about the App stays. */
    async setPrivateKey(id: string, privateKeyEnc: string): Promise<GithubApp | null> {
        const [row] = await this.db.update(agentGithubApps).set({ privateKeyEnc, updatedAt: new Date() }).where(eq(agentGithubApps.id, id)).returning();
        return row ?? null;
    }

    /** What GitHub says the App can do now: kept so the dashboard can show missing permissions without a call. */
    async setAccess(id: string, permissions: Record<string, string> | null, events: string[] | null): Promise<GithubApp | null> {
        const [row] = await this.db.update(agentGithubApps).set({ permissions, events, updatedAt: new Date() }).where(eq(agentGithubApps.id, id)).returning();
        return row ?? null;
    }

    async upsertBySlug(values: NewAgentGithubApp): Promise<GithubApp> {
        const [row] = await this.db
            .insert(agentGithubApps)
            .values(values)
            .onConflictDoUpdate({
                target: agentGithubApps.slug,
                set: { ...values, updatedAt: new Date() },
            })
            .returning();
        return row;
    }
}

@Injectable()
export class GithubInstallationsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<GithubInstallation[]> {
        return await this.db.select().from(agentGithubInstallations).orderBy(desc(agentGithubInstallations.updatedAt));
    }

    async findByInstallationId(installationId: number): Promise<GithubInstallation | null> {
        const [row] = await this.db
            .select()
            .from(agentGithubInstallations)
            .where(eq(agentGithubInstallations.installationId, installationId));
        return row ?? null;
    }

    async upsert(values: {
        appId: string;
        installationId: number;
        accountLogin: string;
        accountType?: string | null;
        repositorySelection?: string | null;
        suspended?: boolean;
    }): Promise<GithubInstallation> {
        const [row] = await this.db
            .insert(agentGithubInstallations)
            .values({ ...values, updatedAt: new Date() })
            .onConflictDoUpdate({
                target: agentGithubInstallations.installationId,
                set: { ...values, updatedAt: new Date() },
            })
            .returning();
        return row;
    }
}

@Injectable()
export class GithubRepositoriesRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(): Promise<GithubRepository[]> {
        return await this.db.select().from(agentGithubRepositories).orderBy(agentGithubRepositories.fullName);
    }

    async findByFullName(fullName: string): Promise<GithubRepository | null> {
        const wanted = fullName.trim().toLowerCase();
        const rows = await this.db.select().from(agentGithubRepositories);
        return rows.find((row) => row.fullName.toLowerCase() === wanted) ?? null;
    }

    async replaceForInstallation(
        installationId: number,
        repositories: Array<{
            fullName: string;
            private?: boolean;
            defaultBranch?: string | null;
            permissions?: Record<string, boolean> | null;
        }>,
    ): Promise<void> {
        await this.db.delete(agentGithubRepositories).where(eq(agentGithubRepositories.installationId, installationId));
        if (!repositories.length) return;
        await this.db.insert(agentGithubRepositories).values(
            repositories.map((repo) => ({
                installationId,
                fullName: repo.fullName,
                private: repo.private ?? false,
                defaultBranch: repo.defaultBranch ?? null,
                permissions: repo.permissions ?? null,
                updatedAt: new Date(),
            })),
        );
    }
}
