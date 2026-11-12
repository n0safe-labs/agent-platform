import { Inject, Injectable } from '@nestjs/common';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from '@/config/drizzle/schema';
import { DATABASE_CONNECTION } from './tokens';

export type Database = NodePgDatabase<typeof schema>;

@Injectable()
export class DatabaseService {
    constructor(@Inject(DATABASE_CONNECTION) private readonly _db: Database) {}

    get db(): Database {
        return this._db;
    }
}
