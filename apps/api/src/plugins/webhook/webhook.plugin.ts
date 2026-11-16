import { createHash, createHmac } from 'crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
    SDK_VERSION,
    WebhookAuthError,
    WebhookFormatError,
    parseManifest,
    type BotIdentity,
    type ConfigField,
    type HostStatus,
    type PlatformPlugin,
    type PluginContext,
    type PluginHttpResponse,
    type WebhookDelivery,
    type WorkGateway,
    type WorkItem,
    type WorkSourceFacet,
} from '@agent-platform/plugin-sdk';
import { safeEqual } from '@/core/auth/token';
import { isPublicUrl } from '@/core/net/public-url';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { mapPayload } from './template';

const DELIVERIES_KEY = 'deliveries';
const MAX_DELIVERIES = 50;
const MAX_BODY = 256 * 1024;

export interface WebhookDeliveryRow {
    deliveryId: string;
    receivedAt: string;
    event: string;
    outcome: 'accepted' | 'ignored';
    reason: string | null;
    title: string | null;
    scope: string | null;
}

/** The synthetic identity: a webhook has no account to read, so the bot is this server. */
export function webhookBot(): BotIdentity {
    return {
        name: 'Webhook',
        slug: 'webhook',
        handle: '@webhook',
        mentionHandles: ['@webhook'],
        triggerLabel: 'agent',
        triageLabel: 'agent-review',
        botLogin: 'webhook',
        avatarUrl: '',
        ownerLogin: null,
        assignee: null,
        speaksAs: 'app',
        speakerLogin: 'webhook',
    };
}

/** `sha256=<hex>` or a bare hex digest, both accepted. */
export function webhookSignature(secret: string, rawBody: string): string {
    return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function webhookDeliveryAuthentic(secret: string, delivery: Pick<WebhookDelivery, 'headers' | 'rawBody' | 'query'>): boolean {
    if (!secret) return false;
    if (delivery.query?.token && safeEqual(delivery.query.token, secret)) return true;
    const header = delivery.headers['x-webhook-signature'] ?? delivery.headers['x-hub-signature-256'] ?? delivery.headers['x-hub-signature'];
    if (!header) return false;
    const given = header.trim().toLowerCase().replace(/^sha256=/, '');
    return safeEqual(given, webhookSignature(secret, delivery.rawBody));
}

/**
 * The generic webhook: any service that can POST JSON can ask for work here. The operator writes a small JSON template
 * (`{"title":"{{issue.title}}","body":"{{issue.body}}","scope":"acme/app"}`) and a shared secret; every delivery is
 * verified, mapped to one job, and kept in a short delivery log readable at `/plugins/inbound-webhook/deliveries`.
 */
@Injectable()
export class WebhookPlatformPlugin implements PlatformPlugin, OnModuleInit {
    readonly manifest = parseManifest({
        id: 'inbound-webhook',
        kind: 'platform',
        provides: ['work-source'],
        name: 'Webhook',
        description: 'A configurable inbound webhook: map any JSON payload to a job with a template, signed with a shared secret, with a delivery log.',
        version: '1.0.0',
        sdk: SDK_VERSION,
        config: [
            { type: 'secret', key: 'secret', label: 'Signing secret', required: true, generate: true, help: 'Sent as X-Webhook-Signature: sha256=<hmac>, or appended to the URL as ?token=…' },
            {
                type: 'text',
                key: 'template',
                label: 'Payload template',
                required: true,
                multiline: true,
                default: '{"title":"{{title}}","body":"{{body}}"}',
                help: 'JSON with {{dot.path}} placeholders. `title` is required; `body`, `scope`, `number`, `labels` and `actor` are optional.',
            },
            { type: 'text', key: 'scope', label: 'Default project', help: 'A work scope (a Jira project key, a repository) used when the template does not render one.' },
        ] satisfies ConfigField[],
    });

    readonly workSource: WorkSourceFacet;
    private readonly bot = webhookBot();

    constructor(private readonly registry: PluginRegistry) {
        const gateway: WorkGateway = {
            // A webhook has nowhere to answer: there is no ticket or comment to write to.
            upsertComment: async () => null,
            react: async () => undefined,
            createIssue: async () => {
                throw new Error('The webhook platform cannot create tickets; teams that need them should use their own platform');
            },
            getIssue: async () => null,
            formatRef: (scope, number) => (number ? `${scope}#${number}` : scope),
        };
        this.workSource = {
            gateway,
            handleWebhook: (ctx, delivery) => this.handleWebhook(ctx, delivery),
            listScopes: async (ctx) => {
                const scope = String(ctx.config.scope ?? '').trim();
                return scope ? [{ id: scope, label: scope, kind: 'project' as const }] : [];
            },
            listPeople: async () => [],
            listWorkItems: async (): Promise<WorkItem[]> => [],
            listLabels: async () => [],
        };
    }

    onModuleInit(): void {
        this.registry.register(this, 'builtin');
    }

    private configured(ctx: PluginContext): boolean {
        return Boolean(ctx.secret('secret') && String(ctx.config.template ?? '').trim());
    }

    async getBot(ctx: PluginContext): Promise<BotIdentity | null> {
        return this.configured(ctx) ? this.bot : null;
    }

    async status(ctx: PluginContext): Promise<HostStatus> {
        if (!this.configured(ctx)) return { configured: false, bot: null, installUrl: null, installed: false, appUrl: null, installations: [], repositories: [], scopes: [] };
        const scope = String(ctx.config.scope ?? '').trim();
        const warnings: string[] = [];
        if (!isPublicUrl(ctx.urls.publicApi)) warnings.push(`The sender cannot reach this server (${ctx.urls.publicApi}). Set PUBLIC_API_URL to a public address.`);
        if (!scope && !/\{\{\s*scope\s*\}\}/.test(String(ctx.config.template ?? ''))) warnings.push('No default project is set and the template renders none: deliveries will be refused.');
        return {
            configured: true,
            bot: this.bot,
            installUrl: null,
            installed: true,
            appUrl: null,
            warnings,
            webhookHint: 'POST JSON to this address with X-Webhook-Signature: sha256=<hmac of the body>, or append ?token=<your secret>.',
            installations: [],
            repositories: [],
            scopes: scope ? [{ id: scope, label: scope, kind: 'project' }] : [],
        };
    }

    async sync(): Promise<{ installations: number; repositories: number }> {
        return { installations: 0, repositories: 0 };
    }

    async handleHttp(ctx: PluginContext, request: { method: string; path: string }): Promise<PluginHttpResponse> {
        if (request.method === 'GET' && (request.path === 'deliveries' || request.path === 'deliveries/')) {
            return { type: 'json', body: { deliveries: (await ctx.store.get<WebhookDeliveryRow[]>(DELIVERIES_KEY)) ?? [] } };
        }
        return { type: 'json', status: 404, body: { message: 'Not found' } };
    }

    private async log(ctx: PluginContext, row: WebhookDeliveryRow): Promise<void> {
        const previous = (await ctx.store.get<WebhookDeliveryRow[]>(DELIVERIES_KEY)) ?? [];
        await ctx.store.set(DELIVERIES_KEY, [row, ...previous].slice(0, MAX_DELIVERIES));
    }

    private async handleWebhook(ctx: PluginContext, delivery: WebhookDelivery) {
        const secret = ctx.secret('secret') ?? '';
        const deliveryId = `webhook:${delivery.headers['x-webhook-id'] ?? delivery.headers['x-delivery-id'] ?? createHash('sha256').update(delivery.rawBody).digest('hex').slice(0, 32)}`;
        const refuse = async (reason: string) => {
            await this.log(ctx, { deliveryId, receivedAt: new Date().toISOString(), event: delivery.headers['x-webhook-event'] ?? 'payload', outcome: 'ignored', reason, title: null, scope: null });
            throw new WebhookAuthError(reason);
        };
        if (!this.configured(ctx)) await refuse('the webhook is not configured');
        if (delivery.rawBody.length > MAX_BODY) throw new WebhookFormatError(`payload is larger than ${MAX_BODY / 1024} KB`);
        if (!webhookDeliveryAuthentic(secret, delivery)) await refuse('invalid signature');

        let mapping;
        try {
            mapping = mapPayload(String(ctx.config.template ?? ''), String(ctx.config.scope ?? '').trim(), delivery.rawBody);
        } catch (error) {
            await this.log(ctx, {
                deliveryId,
                receivedAt: new Date().toISOString(),
                event: delivery.headers['x-webhook-event'] ?? 'payload',
                outcome: 'ignored',
                reason: error instanceof Error ? error.message : 'could not map the payload',
                title: null,
                scope: null,
            });
            throw error;
        }
        await this.log(ctx, {
            deliveryId,
            receivedAt: new Date().toISOString(),
            event: delivery.headers['x-webhook-event'] ?? 'payload',
            outcome: 'accepted',
            reason: null,
            title: mapping.title,
            scope: mapping.scope,
        });
        return [
            {
                type: 'work' as const,
                deliveryId,
                work: {
                    scope: mapping.scope,
                    number: mapping.number,
                    targetType: 'issue' as const,
                    title: mapping.title,
                    labels: mapping.labels,
                },
                trigger: {
                    event: 'issue_opened',
                    action: 'opened',
                    actor: mapping.actor ?? delivery.headers['x-webhook-actor'] ?? 'webhook',
                    body: mapping.body,
                    targetType: 'issue' as const,
                },
            },
        ];
    }
}
