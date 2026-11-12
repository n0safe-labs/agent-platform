import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'drizzle-kit';

// drizzle-kit does not read the repo-root .env for us; load it for db:generate.
function loadDotEnv(): void {
    if (process.env.DATABASE_URL) return;
    for (const file of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '..', '..', '.env')]) {
        if (!existsSync(file)) continue;
        for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
            const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
            if (match && process.env[match[1]] === undefined) {
                process.env[match[1]] = match[2].trim();
            }
        }
        return;
    }
}

loadDotEnv();

export default defineConfig({
    out: './src/config/drizzle/migrations',
    schema: './src/config/drizzle/schema/index.ts',
    dialect: 'postgresql',
    dbCredentials: {
        url: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/agent_platform',
    },
});
