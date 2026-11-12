import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { loadEnv } from './config/env/env';
import { agentApiTokens, agentUsers } from './config/drizzle/schema';
import { generateToken, hashToken, tokenPrefix } from './core/auth/token';

/**
 * Operator CLI (needs shell access to the container, which is the trust boundary):
 *
 *   bun run cli                            apply pending migrations   (in Docker: bun run --cwd apps/api cli ...)
 *   bun run cli mint-token <name> [admin|viewer] [days]
 *                                          create an API token for scripts/CI (printed once)
 *   bun run cli add-admin <github-login>
 *                                          allow a GitHub login to sign in as administrator (recovery)
 */
async function main() {
    const env = loadEnv();
    const pool = new Pool({ connectionString: env.DATABASE_URL });
    const db = drizzle(pool);
    const [command, ...args] = process.argv.slice(2);

    try {
        if (!command || command === 'migrate') {
            await migrate(db, { migrationsFolder: './src/config/drizzle/migrations' });
            console.log('✅ Migrations applied');
        } else if (command === 'mint-token') {
            const [name, roleArg = 'admin', days] = args;
            if (!name) throw new Error('usage: mint-token <name> [admin|viewer] [days]');
            if (roleArg !== 'admin' && roleArg !== 'viewer') throw new Error('role must be admin or viewer');
            const token = generateToken('apt_');
            await db.insert(agentApiTokens).values({
                name,
                tokenHash: hashToken(token),
                prefix: tokenPrefix(token),
                role: roleArg,
                createdBy: 'cli',
                expiresAt: days ? new Date(Date.now() + Number(days) * 86_400_000) : null,
            });
            // The token is the ONLY output so it can be captured with $(...).
            console.log(token);
        } else if (command === 'add-admin') {
            const login = args[0]?.toLowerCase();
            if (!login || !/^[a-z0-9](?:[a-z0-9-]{0,38})$/.test(login)) throw new Error('usage: add-admin <github-login>');
            const [existing] = await db.select().from(agentUsers).where(eq(agentUsers.login, login)).limit(1);
            if (existing) {
                await db.update(agentUsers).set({ role: 'admin', disabled: false }).where(eq(agentUsers.id, existing.id));
            } else {
                await db.insert(agentUsers).values({ login, role: 'admin', createdBy: 'cli' });
            }
            console.log(`✅ ${login} can now sign in with GitHub as an administrator`);
        } else {
            throw new Error(`unknown command "${command}"`);
        }
    } finally {
        await pool.end();
    }
}

main().catch((error) => {
    console.error('❌', error instanceof Error ? error.message : error);
    process.exit(1);
});
