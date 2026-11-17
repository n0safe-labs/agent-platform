import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '@/core/auth/principal';
import { MetricsAuthGuard } from './metrics-auth.guard';

const context = (request: { authorization?: string; principal?: Principal | null }): ExecutionContext =>
    ({
        switchToHttp: () => ({ getRequest: () => ({ headers: request.authorization ? { authorization: request.authorization } : {}, principal: request.principal ?? null }) }),
    }) as unknown as ExecutionContext;

const admin: Principal = { kind: 'user', login: 'root', role: 'admin' };
const viewer: Principal = { kind: 'user', login: 'reader', role: 'viewer' };

describe('MetricsAuthGuard', () => {
    const guard = new MetricsAuthGuard();
    const previous = process.env.METRICS_TOKEN;

    beforeEach(() => {
        process.env.METRICS_TOKEN = 'scrape-secret';
    });

    afterEach(() => {
        if (previous === undefined) delete process.env.METRICS_TOKEN;
        else process.env.METRICS_TOKEN = previous;
    });

    it('denies anonymous scrapes', () => {
        expect(() => guard.canActivate(context({}))).toThrow(UnauthorizedException);
    });

    it('denies a viewer session and a wrong or missing bearer', () => {
        expect(() => guard.canActivate(context({ principal: viewer }))).toThrow(ForbiddenException);
        expect(() => guard.canActivate(context({ authorization: 'Bearer nope' }))).toThrow(UnauthorizedException);
        expect(() => guard.canActivate(context({ authorization: 'Basic scrape-secret' }))).toThrow(UnauthorizedException);
    });

    it('denies the bearer token when METRICS_TOKEN is unset, even for a valid-looking header', () => {
        delete process.env.METRICS_TOKEN;
        expect(() => guard.canActivate(context({ authorization: 'Bearer scrape-secret' }))).toThrow(UnauthorizedException);
        expect(guard.canActivate(context({ principal: admin }))).toBe(true);
    });

    it('allows the configured bearer token and an administrator', () => {
        expect(guard.canActivate(context({ authorization: 'Bearer scrape-secret' }))).toBe(true);
        expect(guard.canActivate(context({ principal: admin }))).toBe(true);
    });
});
