import { pgTable, uuid, text, timestamp, boolean } from 'drizzle-orm/pg-core';

/** MCP servers administrators register so agent jobs can use their tools and context. Tokens are encrypted at rest. */
export const agentMcpServers = pgTable('agent_mcp_servers', {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Slug-ish, unique: workers receive it as the server name. */
    name: text('name').notNull().unique(),
    url: text('url').notNull(),
    /** AES-256-GCM ciphertext, never returned by the API. */
    tokenEnc: text('token_enc'),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export type AgentMcpServer = typeof agentMcpServers.$inferSelect;
