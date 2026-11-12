import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, isNull, lt, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentAccessRequests, agentApiTokens, agentSessions, agentUsers } from '@/config/drizzle/schema';
import type { AgentAccessRequest, AgentApiToken, AgentSession, AgentUser } from '@/config/drizzle/schema';

@Injectable()
export class AuthRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    // ---- users ----
    async findUserById(id: string): Promise<AgentUser | null> {
        const [row] = await this.db.select().from(agentUsers).where(eq(agentUsers.id, id)).limit(1);
        return row ?? null;
    }
    async findUserByGithubId(plugin: string, githubId: number): Promise<AgentUser | null> {
        const [row] = await this.db.select().from(agentUsers).where(and(eq(agentUsers.authPlugin, plugin), eq(agentUsers.githubId, githubId))).limit(1);
        return row ?? null;
    }
    async findUserByLogin(plugin: string, login: string): Promise<AgentUser | null> {
        const [row] = await this.db.select().from(agentUsers).where(and(eq(agentUsers.authPlugin, plugin), eq(agentUsers.login, login.toLowerCase()))).limit(1);
        return row ?? null;
    }
    async listUsers(): Promise<AgentUser[]> {
        return await this.db.select().from(agentUsers).orderBy(asc(agentUsers.login));
    }
    async createUser(values: { authPlugin?: string; login: string; role: 'admin' | 'viewer'; githubId?: number | null; name?: string | null; avatarUrl?: string | null; createdBy?: string | null }): Promise<AgentUser> {
        const [row] = await this.db
            .insert(agentUsers)
            .values({ ...values, login: values.login.toLowerCase() })
            .onConflictDoNothing()
            .returning();
        if (row) return row;
        const existing = await this.findUserByLogin(values.authPlugin ?? 'github', values.login);
        if (!existing) throw new Error('Could not create user');
        return existing;
    }
    async updateUser(id: string, values: Partial<Pick<AgentUser, 'role' | 'disabled' | 'githubId' | 'name' | 'avatarUrl' | 'lastLoginAt'>>): Promise<AgentUser | null> {
        const [row] = await this.db.update(agentUsers).set(values).where(eq(agentUsers.id, id)).returning();
        return row ?? null;
    }
    async deleteUser(id: string): Promise<void> {
        await this.db.delete(agentUsers).where(eq(agentUsers.id, id));
    }
    async countActiveAdmins(): Promise<number> {
        const [row] = await this.db
            .select({ n: sql<number>`count(*)::int` })
            .from(agentUsers)
            .where(and(eq(agentUsers.role, 'admin'), eq(agentUsers.disabled, false)));
        return row?.n ?? 0;
    }

    // ---- sessions ----
    async createSession(values: { tokenHash: string; kind: 'user' | 'setup'; userId?: string | null; userAgent?: string | null; expiresAt: Date }): Promise<AgentSession> {
        const [row] = await this.db.insert(agentSessions).values(values).returning();
        return row;
    }
    async findSessionByHash(tokenHash: string): Promise<AgentSession | null> {
        const [row] = await this.db.select().from(agentSessions).where(eq(agentSessions.tokenHash, tokenHash)).limit(1);
        return row ?? null;
    }
    async touchSession(id: string): Promise<void> {
        await this.db.update(agentSessions).set({ lastSeenAt: new Date() }).where(eq(agentSessions.id, id));
    }
    async deleteSession(id: string): Promise<void> {
        await this.db.delete(agentSessions).where(eq(agentSessions.id, id));
    }
    async deleteSetupSessions(): Promise<void> {
        await this.db.delete(agentSessions).where(eq(agentSessions.kind, 'setup'));
    }
    async deleteSessionsForUser(userId: string): Promise<void> {
        await this.db.delete(agentSessions).where(eq(agentSessions.userId, userId));
    }
    async deleteExpiredSessions(): Promise<void> {
        await this.db.delete(agentSessions).where(lt(agentSessions.expiresAt, new Date()));
    }

    // ---- api tokens ----
    async createToken(values: { name: string; tokenHash: string; prefix: string; role: 'admin' | 'viewer'; createdBy?: string | null; expiresAt?: Date | null }): Promise<AgentApiToken> {
        const [row] = await this.db.insert(agentApiTokens).values(values).returning();
        return row;
    }
    async findTokenByHash(tokenHash: string): Promise<AgentApiToken | null> {
        const [row] = await this.db.select().from(agentApiTokens).where(eq(agentApiTokens.tokenHash, tokenHash)).limit(1);
        return row ?? null;
    }
    async listTokens(): Promise<AgentApiToken[]> {
        return await this.db.select().from(agentApiTokens).orderBy(desc(agentApiTokens.createdAt));
    }
    async touchToken(id: string): Promise<void> {
        await this.db.update(agentApiTokens).set({ lastUsedAt: new Date() }).where(eq(agentApiTokens.id, id));
    }
    async revokeToken(id: string): Promise<boolean> {
        const rows = await this.db
            .update(agentApiTokens)
            .set({ revokedAt: new Date() })
            .where(and(eq(agentApiTokens.id, id), isNull(agentApiTokens.revokedAt)))
            .returning({ id: agentApiTokens.id });
        return rows.length > 0;
    }

    // ---- access requests ----
    async recordAccessRequest(person: { authPlugin: string; githubId: number; login: string; name?: string | null; avatarUrl?: string | null }): Promise<void> {
        await this.db
            .insert(agentAccessRequests)
            .values({ authPlugin: person.authPlugin, githubId: person.githubId, login: person.login.toLowerCase(), name: person.name ?? null, avatarUrl: person.avatarUrl ?? null })
            .onConflictDoUpdate({
                target: [agentAccessRequests.authPlugin, agentAccessRequests.githubId],
                set: {
                    login: person.login.toLowerCase(),
                    name: person.name ?? null,
                    avatarUrl: person.avatarUrl ?? null,
                    attempts: sql`${agentAccessRequests.attempts} + 1`,
                    lastRequestedAt: new Date(),
                },
            });
    }
    async listAccessRequests(): Promise<AgentAccessRequest[]> {
        return await this.db.select().from(agentAccessRequests).orderBy(desc(agentAccessRequests.lastRequestedAt));
    }
    async findAccessRequest(id: string): Promise<AgentAccessRequest | null> {
        const [row] = await this.db.select().from(agentAccessRequests).where(eq(agentAccessRequests.id, id)).limit(1);
        return row ?? null;
    }
    async deleteAccessRequest(id: string): Promise<boolean> {
        const rows = await this.db.delete(agentAccessRequests).where(eq(agentAccessRequests.id, id)).returning({ id: agentAccessRequests.id });
        return rows.length > 0;
    }
    async deleteAccessRequestByGithubId(plugin: string, githubId: number): Promise<void> {
        await this.db.delete(agentAccessRequests).where(and(eq(agentAccessRequests.authPlugin, plugin), eq(agentAccessRequests.githubId, githubId)));
    }
}
