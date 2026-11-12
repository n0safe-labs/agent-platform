import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { AuthService, SESSION_COOKIE } from './auth.service';
import { runWithPrincipal } from './principal';

export function parseCookies(header: string | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const part of (header ?? '').split(';')) {
        const index = part.indexOf('=');
        if (index < 0) continue;
        const name = part.slice(0, index).trim();
        const value = part.slice(index + 1).trim();
        if (!name || name in out) continue; // first occurrence wins
        try {
            out[name] = decodeURIComponent(value);
        } catch {
            // ignore undecodable cookies
        }
    }
    return out;
}

export function bearerFrom(header: string | undefined): string | undefined {
    const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
    return match?.[1];
}

/**
 * Resolves who is calling (cookie session or Bearer API token) and makes it available to the
 * whole request through AsyncLocalStorage. Enforcement is the guard's job.
 */
@Injectable()
export class AuthMiddleware implements NestMiddleware {
    constructor(private readonly auth: AuthService) {}

    async use(request: Request, _response: Response, next: NextFunction): Promise<void> {
        let principal = null;
        try {
            principal = await this.auth.authenticate({
                sessionToken: parseCookies(request.headers.cookie)[SESSION_COOKIE],
                bearer: bearerFrom(request.headers.authorization),
            });
        } catch {
            principal = null; // an auth backend hiccup must never turn into access
        }
        (request as Request & { principal?: unknown }).principal = principal;
        runWithPrincipal(principal, () => next());
    }
}
