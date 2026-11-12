import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * User and API-token management (administrators only). Sign-in itself is a browser redirect flow
 * (`/auth/login`, `/auth/callback`, served by whichever platform plugin provides sign-in) and is not part of this
 * contract.
 * Routes: /auth/users/*, /auth/tokens/*
 */
export const roleSchema = z.enum(['admin', 'viewer']);

export const authUserSchema = z.object({
    id: z.string(),
    /** The platform plugin this account signs in with. */
    platform: z.string(),
    login: z.string(),
    githubId: z.number().nullable(),
    name: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    role: roleSchema,
    disabled: z.boolean(),
    createdAt: z.string(),
    lastLoginAt: z.string().nullable(),
});

export const apiTokenSchema = z.object({
    id: z.string(),
    name: z.string(),
    prefix: z.string(),
    role: roleSchema,
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    lastUsedAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
});

export const accessRequestSchema = z.object({
    id: z.string(),
    platform: z.string(),
    githubId: z.number(),
    login: z.string(),
    name: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    attempts: z.number(),
    lastRequestedAt: z.string(),
});

export const authContract = oc.tag('Auth').prefix('/auth').router({
    usersList: oc
        .route({ method: 'GET', path: '/users', summary: 'List users (allowlist)' })
        .input(z.object({}))
        .output(z.object({ users: z.array(authUserSchema) })),
    usersAdd: oc
        .route({ method: 'POST', path: '/users/add', summary: 'Allow a real GitHub account (picked, never typed) to sign in' })
        .input(z.object({ githubId: z.number().int().positive(), role: roleSchema, /** The sign-in platform the account belongs to (default: the only one enabled). */ platform: z.string().max(64).optional() }))
        .output(z.object({ user: authUserSchema })),
    usersSetRole: oc
        .route({ method: 'POST', path: '/users/role', summary: 'Change a user\'s role' })
        .input(z.object({ id: z.string(), role: roleSchema }))
        .output(z.object({ user: authUserSchema })),
    requestsList: oc
        .route({ method: 'GET', path: '/requests', summary: 'People who tried to sign in and are waiting for approval' })
        .input(z.object({}))
        .output(z.object({ requests: z.array(accessRequestSchema) })),
    requestsApprove: oc
        .route({ method: 'POST', path: '/requests/approve', summary: 'Approve an access request with a role' })
        .input(z.object({ id: z.string(), role: roleSchema }))
        .output(z.object({ user: authUserSchema })),
    requestsDismiss: oc
        .route({ method: 'POST', path: '/requests/dismiss', summary: 'Dismiss an access request' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ dismissed: z.boolean() })),
    usersSetDisabled: oc
        .route({ method: 'POST', path: '/users/disable', summary: 'Disable or re-enable a user' })
        .input(z.object({ id: z.string(), disabled: z.boolean() }))
        .output(z.object({ user: authUserSchema })),
    usersRemove: oc
        .route({ method: 'POST', path: '/users/remove', summary: 'Remove a user' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ removed: z.boolean() })),
    tokensList: oc
        .route({ method: 'GET', path: '/tokens', summary: 'List API tokens' })
        .input(z.object({}))
        .output(z.object({ tokens: z.array(apiTokenSchema) })),
    tokensCreate: oc
        .route({ method: 'POST', path: '/tokens/create', summary: 'Create an API token (shown once)' })
        .input(
            z.object({
                /** Optional label; generated from the role and date when omitted (the dashboard never sends one). */
                name: z.string().trim().min(1).max(80).optional(),
                role: roleSchema.default('viewer'),
                expiresInDays: z.coerce.number().int().min(1).max(3650).optional(),
            }),
        )
        .output(z.object({ token: z.string(), record: apiTokenSchema })),
    tokensRevoke: oc
        .route({ method: 'POST', path: '/tokens/revoke', summary: 'Revoke an API token' })
        .input(z.object({ id: z.string() }))
        .output(z.object({ revoked: z.boolean() })),
});

export type AuthContract = typeof authContract;
