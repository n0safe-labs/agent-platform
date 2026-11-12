import { Global, Injectable, Module } from '@nestjs/common';
import { loadEnv, type Env } from './env';

/** Typed, validated access to environment configuration. */
@Injectable()
export class EnvService {
    private readonly env: Env = loadEnv();

    get<K extends keyof Env>(key: K): Env[K];
    get<K extends keyof Env>(key: K, fallback: NonNullable<Env[K]>): NonNullable<Env[K]>;
    get<K extends keyof Env>(key: K, fallback?: NonNullable<Env[K]>): Env[K] {
        const value = this.env[key];
        if (value === undefined || value === null) return fallback as Env[K];
        // An empty string only falls back when the caller supplied a fallback; otherwise it is
        // a legitimate value (e.g. a `default('')` string that callers `.split()`).
        if (value === '' && fallback !== undefined) return fallback as Env[K];
        return value;
    }

    isProduction(): boolean {
        return this.env.NODE_ENV === 'production';
    }
}

@Global()
@Module({
    providers: [EnvService],
    exports: [EnvService],
})
export class EnvModule {}
