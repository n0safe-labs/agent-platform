import { Injectable } from '@nestjs/common';
import { and, desc, eq, lt } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentWebhookDeliveries } from '@/config/drizzle/schema';

export type DeliveryOutcomeKind = 'created' | 'ignored' | 'rejected' | 'refreshed' | 'answered';

/**
 * Idempotency ledger for webhook deliveries. A repeated delivery must
 * never create a second job — and, when nothing happens, the row says why, so the
dashboard can explain a silence instead of leaving the operator guessing.
 */
@Injectable()
export class AgentWebhookDeliveriesRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    /** Returns `false` when this delivery id was already recorded. */
    async record(input: {
        deliveryId: string;
        sourcePlugin: string;
        event: string;
        action?: string | null;
        repositoryFullName?: string | null;
    }): Promise<boolean> {
        const rows = await this.db
            .insert(agentWebhookDeliveries)
            .values({
                deliveryId: input.deliveryId,
                sourcePlugin: input.sourcePlugin,
                event: input.event,
                action: input.action ?? null,
                repositoryFullName: input.repositoryFullName ?? null,
            })
            .onConflictDoNothing({ target: agentWebhookDeliveries.deliveryId })
            .returning();
        return rows.length > 0;
    }

    /** What the trigger policy did with the delivery (and, when it did nothing, why). Best effort. */
    async settle(
        deliveryId: string,
        outcome: DeliveryOutcomeKind,
        reason?: string | null,
        jobId?: string | null,
    ): Promise<void> {
        await this.db
            .update(agentWebhookDeliveries)
            .set({ outcome, reason: reason ? reason.slice(0, 500) : null, ...(jobId ? { jobId } : {}) })
            .where(eq(agentWebhookDeliveries.deliveryId, deliveryId));
    }

    /** Latest deliveries, newest first: the "why did nothing happen?" view. */
    async recent(options: { sourcePlugin?: string; limit?: number; outcome?: DeliveryOutcomeKind } = {}) {
        const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
        return await this.db
            .select()
            .from(agentWebhookDeliveries)
            .where(
                and(
                    options.sourcePlugin ? eq(agentWebhookDeliveries.sourcePlugin, options.sourcePlugin) : undefined,
                    options.outcome ? eq(agentWebhookDeliveries.outcome, options.outcome) : undefined,
                ),
            )
            .orderBy(desc(agentWebhookDeliveries.receivedAt))
            .limit(limit);
    }

    async attachJob(deliveryId: string, jobId: string): Promise<void> {
        await this.db
            .update(agentWebhookDeliveries)
            .set({ jobId })
            .where(and(eq(agentWebhookDeliveries.deliveryId, deliveryId)));
    }

    /**
     * Forget deliveries older than `olderThanDays`. Platforms only redeliver for a short while, so a long window keeps
     * idempotency intact while the ledger (and its `delivery_id` uniqueness) stays small. Returns the number removed.
     */
    async prune(olderThanDays = 30): Promise<number> {
        const cutoff = new Date(Date.now() - Math.max(olderThanDays, 1) * 24 * 3600 * 1000);
        const removed = await this.db
            .delete(agentWebhookDeliveries)
            .where(lt(agentWebhookDeliveries.receivedAt, cutoff))
            .returning({ id: agentWebhookDeliveries.id });
        return removed.length;
    }
}
