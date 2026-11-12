import { Global, Module } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { EnvService } from '@/config/env/env.module';
import * as schema from '@/config/drizzle/schema';
import { DatabaseService, type Database } from './database.service';
import { DATABASE_CONNECTION } from './tokens';

/**
 * Database (CORE, global)
 *
 * Owns the single Postgres pool. Only repositories inject `DatabaseService`.
 */
@Global()
@Module({
    providers: [
        {
            provide: DATABASE_CONNECTION,
            useFactory: (envService: EnvService): Database => {
                const pool = new Pool({ connectionString: envService.get('DATABASE_URL') });
                return drizzle(pool, { schema });
            },
            inject: [EnvService],
        },
        DatabaseService,
    ],
    exports: [DATABASE_CONNECTION, DatabaseService],
})
export class DatabaseModule {}
