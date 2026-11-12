import { BadRequestException, Controller, UseInterceptors } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { authContract } from '@agent-platform/api-contracts';
import type { AgentAccessRequest, AgentApiToken, AgentUser } from '@/config/drizzle/schema';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { AccessChangedInterceptor } from './access-changed.interceptor';
import { AuthService } from './auth.service';
import { RequireRole } from './decorators';
import { actorLabel, currentPrincipal } from './principal';

const iso = (date: Date | null) => (date ? date.toISOString() : null);

const adaptUser = (user: AgentUser) => ({
    id: user.id,
    platform: user.authPlugin,
    login: user.login,
    githubId: user.githubId,
    name: user.name,
    avatarUrl: user.avatarUrl,
    role: user.role,
    disabled: user.disabled,
    createdAt: user.createdAt.toISOString(),
    lastLoginAt: iso(user.lastLoginAt),
});

const adaptRequest = (request: AgentAccessRequest) => ({
    id: request.id,
    platform: request.authPlugin,
    githubId: request.githubId,
    login: request.login,
    name: request.name,
    avatarUrl: request.avatarUrl,
    attempts: request.attempts,
    lastRequestedAt: request.lastRequestedAt.toISOString(),
});

const adaptToken = (token: AgentApiToken) => ({
    id: token.id,
    name: token.name,
    prefix: token.prefix,
    role: token.role,
    createdBy: token.createdBy,
    createdAt: token.createdAt.toISOString(),
    lastUsedAt: iso(token.lastUsedAt),
    expiresAt: iso(token.expiresAt),
    revokedAt: iso(token.revokedAt),
});

/** User + API-token management. Administrators only (enforced by the global guard). */
@Controller()
@RequireRole('admin')
@UseInterceptors(AccessChangedInterceptor)
export class AuthManagementController {
    constructor(
        private readonly auth: AuthService,
        private readonly registry: PluginRegistry,
    ) {}

    @Implement(authContract.usersList)
    usersList() {
        return implement(authContract.usersList).handler(async () => ({ users: (await this.auth.listUsers()).map(adaptUser) }));
    }

    /** The account is picked from a list, then re-verified with GitHub by id: a login string is never trusted. */
    @Implement(authContract.usersAdd)
    usersAdd() {
        return implement(authContract.usersAdd).handler(async ({ input }) => {
            const { plugin, ctx } = await this.registry.platform(input.platform ?? (await this.registry.defaultPlatformId('work-source')));
            if (!plugin.signIn) throw new BadRequestException(`${plugin.manifest.name} cannot sign people in to the dashboard`);
            if (!plugin.workSource?.verifyPerson) throw new BadRequestException(`${plugin.manifest.name} cannot verify accounts`);
            const person = await plugin.workSource.verifyPerson(ctx, input.githubId);
            // Dashboard users are accounts of the sign-in platform, identified by a numeric id.
            if (typeof person.id !== 'number') throw new BadRequestException(`${plugin.manifest.name} accounts cannot sign in to the dashboard`);
            return { user: adaptUser(await this.auth.addVerifiedUser({ platform: plugin.manifest.id, githubId: person.id, login: person.login, avatarUrl: person.avatarUrl }, input.role, actorLabel())) };
        });
    }

    @Implement(authContract.usersSetRole)
    usersSetRole() {
        return implement(authContract.usersSetRole).handler(async ({ input }) => ({
            user: adaptUser(await this.auth.setRole(input.id, input.role)),
        }));
    }

    @Implement(authContract.requestsList)
    requestsList() {
        return implement(authContract.requestsList).handler(async () => ({
            requests: (await this.auth.listAccessRequests()).map(adaptRequest),
        }));
    }

    @Implement(authContract.requestsApprove)
    requestsApprove() {
        return implement(authContract.requestsApprove).handler(async ({ input }) => ({
            user: adaptUser(await this.auth.approveAccessRequest(input.id, input.role, actorLabel())),
        }));
    }

    @Implement(authContract.requestsDismiss)
    requestsDismiss() {
        return implement(authContract.requestsDismiss).handler(async ({ input }) => {
            await this.auth.dismissAccessRequest(input.id);
            return { dismissed: true };
        });
    }

    @Implement(authContract.usersSetDisabled)
    usersSetDisabled() {
        return implement(authContract.usersSetDisabled).handler(async ({ input }) => ({
            user: adaptUser(await this.auth.setDisabled(input.id, input.disabled, currentPrincipal()?.userId)),
        }));
    }

    @Implement(authContract.usersRemove)
    usersRemove() {
        return implement(authContract.usersRemove).handler(async ({ input }) => {
            await this.auth.removeUser(input.id, currentPrincipal()?.userId);
            return { removed: true };
        });
    }

    @Implement(authContract.tokensList)
    tokensList() {
        return implement(authContract.tokensList).handler(async () => ({ tokens: (await this.auth.listTokens()).map(adaptToken) }));
    }

    @Implement(authContract.tokensCreate)
    tokensCreate() {
        return implement(authContract.tokensCreate).handler(async ({ input }) => {
            const { token, record } = await this.auth.createToken({
                name: input.name,
                role: input.role,
                createdBy: actorLabel(),
                expiresInDays: input.expiresInDays,
            });
            return { token, record: adaptToken(record) };
        });
    }

    @Implement(authContract.tokensRevoke)
    tokensRevoke() {
        return implement(authContract.tokensRevoke).handler(async ({ input }) => {
            await this.auth.revokeToken(input.id);
            return { revoked: true };
        });
    }
}
