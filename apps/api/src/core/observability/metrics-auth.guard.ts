import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { bearerFrom } from '@/core/auth/auth.middleware';
import type { Principal } from '@/core/auth/principal';

/** Hash both sides so the comparison is constant time and never leaks the token length. */
const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Scrape auth. The route is `@Public()` only so the global session guard does not reject a
 * machine scraper before this guard runs; this guard is the one that decides.
 *
 * Allowed: `Authorization: Bearer $METRICS_TOKEN`, or an administrator session/API token.
 * When `METRICS_TOKEN` is unset, only administrators can scrape.
 */
@Injectable()
export class MetricsAuthGuard implements CanActivate {
    canActivate(context: ExecutionContext): boolean {
        const request = context.switchToHttp().getRequest<Request & { principal?: Principal | null }>();
        const expected = process.env.METRICS_TOKEN?.trim();
        const bearer = bearerFrom(request.headers.authorization);
        if (expected && bearer && timingSafeEqual(digest(bearer), digest(expected))) return true;

        const principal = request.principal ?? null;
        if (principal?.role === 'admin') return true;

        const reason = 'Metrics require the METRICS_TOKEN bearer token or an administrator session';
        throw principal ? new ForbiddenException(reason) : new UnauthorizedException(reason);
    }
}
