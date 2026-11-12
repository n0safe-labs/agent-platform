import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { authorize } from './auth-policy';
import { AuthService } from './auth.service';
import { PUBLIC_KEY, ROLE_KEY, VIEWER_WRITE_KEY } from './decorators';
import type { Principal, Role } from './principal';

/**
 * Global guard: every route is private unless marked `@Public()`. Rules live in the pure,
 * unit-tested `authorize()` policy.
 */
@Injectable()
export class AuthGuard implements CanActivate {
    constructor(
        private readonly reflector: Reflector,
        private readonly auth: AuthService,
    ) {}

    canActivate(context: ExecutionContext): boolean {
        const request = context.switchToHttp().getRequest<Request & { principal?: Principal | null }>();
        const targets = [context.getHandler(), context.getClass()];
        const decision = authorize({
            principal: request.principal ?? null,
            method: request.method,
            path: request.path,
            isPublic: this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets) === true,
            requiredRole: this.reflector.getAllAndOverride<Role | undefined>(ROLE_KEY, targets),
            allowViewerWrite: this.reflector.getAllAndOverride<boolean>(VIEWER_WRITE_KEY, targets) === true,
            origin: request.headers.origin,
            allowedOrigins: this.auth.allowedOrigins(),
        });
        if (decision.ok) return true;
        throw decision.status === 401 ? new UnauthorizedException(decision.reason) : new ForbiddenException(decision.reason);
    }
}
