import { BadRequestException, ConflictException, ForbiddenException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { ORPCError } from '@orpc/nest';
import { describe, expect, it } from 'vitest';
import { httpExceptionInterceptor, toOrpcError } from './http-exception-interceptor';

describe('toOrpcError', () => {
    it.each([
        [new BadRequestException('nope'), 'BAD_REQUEST', 400, 'nope'],
        [new NotFoundException('missing'), 'NOT_FOUND', 404, 'missing'],
        [new ConflictException('raced'), 'CONFLICT', 409, 'raced'],
        [new ForbiddenException('no'), 'FORBIDDEN', 403, 'no'],
    ])('maps %s to the matching oRPC error', (error, code, status, message) => {
        const mapped = toOrpcError(error) as ORPCError<string, unknown>;
        expect(mapped).toBeInstanceOf(ORPCError);
        expect(mapped.code).toBe(code);
        expect(mapped.status).toBe(status);
        expect(mapped.message).toBe(message);
    });

    it('leaves 5xx and unknown errors alone (they stay 500s)', () => {
        const server = new InternalServerErrorException('boom');
        expect(toOrpcError(server)).toBe(server);
        const plain = new Error('x');
        expect(toOrpcError(plain)).toBe(plain);
    });

    it('turns a plugin\'s user-fixable error into a 4xx with its message, never a 401/403 sign-out', () => {
        const make = (status: number) => Object.assign(new Error('Bad token'), { name: 'PluginUserError', status });
        expect(toOrpcError(make(404))).toMatchObject({ status: 404, message: 'Bad token' });
        expect(toOrpcError(make(401))).toMatchObject({ status: 400, message: 'Bad token' });
        expect(toOrpcError(make(500))).toMatchObject({ status: 400 });
    });

    it('works as an interceptor: rethrows translated errors, passes results through', async () => {
        await expect(httpExceptionInterceptor({ next: async () => { throw new BadRequestException('bad'); } })).rejects.toMatchObject({ code: 'BAD_REQUEST', status: 400 });
        await expect(httpExceptionInterceptor({ next: async () => 42 })).resolves.toBe(42);
    });
});
