import { describe, expect, it } from 'vitest';
import { runWithPrincipal } from '@/core/auth/principal';
import { DocumentsService } from './documents.service';

class FakeRepository {
    rows: Array<Record<string, any>> = [];
    private next = 0;
    private id() {
        return `00000000-0000-0000-0000-${String(++this.next).padStart(12, '0')}`;
    }
    async list(kind?: string, scope?: string) {
        const current = new Map<string, Record<string, any>>();
        for (const row of this.rows) current.set(`${row.kind}\0${row.scope}\0${row.key}`, row);
        return [...current.values()].filter((row) => (!kind || row.kind === kind) && (!scope || row.scope === scope));
    }
    async find(kind: string, scope: string, key: string, version?: number) {
        return this.rows.filter((row) => row.kind === kind && row.scope === scope && row.key === key && (!version || row.version === version)).at(-1) ?? null;
    }
    async versions(kind: string, scope: string, key: string) {
        return this.rows.filter((row) => row.kind === kind && row.scope === scope && row.key === key).reverse();
    }
    async insert(values: Record<string, any>) {
        const row = { id: this.id(), createdAt: new Date(), updatedAt: new Date(), ...values };
        this.rows.push(row);
        return row;
    }
    async remove(kind: string, scope: string, key: string) {
        const before = this.rows.length;
        this.rows = this.rows.filter((row) => !(row.kind === kind && row.scope === scope && row.key === key));
        return before - this.rows.length;
    }
    async nextVersion(kind: string, scope: string, key: string) {
        const rows = this.rows.filter((row) => row.kind === kind && row.scope === scope && row.key === key);
        return Math.max(0, ...rows.map((row) => row.version)) + 1;
    }
}

const asUser = <T>(fn: () => T): T => runWithPrincipal({ kind: 'user', login: 'sam', role: 'admin' }, fn);

describe('document store', () => {
    it('stores immutable versions and reads the current one', async () => {
        const service = new DocumentsService(new FakeRepository() as never);
        const first = await asUser(() => service.put('harness', 'global', 'default', { name: 'one' }));
        const second = await asUser(() => service.put('harness', 'global', 'default', { name: 'two' }));
        expect(first.version).toBe(1);
        expect(second.version).toBe(2);
        expect((await service.get('harness', 'global', 'default')).data).toEqual({ name: 'two' });
        expect((await service.versions('harness', 'global', 'default')).map((entry) => entry.version)).toEqual([2, 1]);
    });

    it('scopes by kind/scope/key and removes every version', async () => {
        const service = new DocumentsService(new FakeRepository() as never);
        await asUser(() => service.put('skill', 'github:a/b', 'review', { body: 'x' }));
        await asUser(() => service.put('skill', 'github:a/b', 'test', { body: 'y' }));
        expect((await service.list('skill', 'github:a/b')).map((entry) => entry.key).sort()).toEqual(['review', 'test']);
        expect(await service.remove('skill', 'github:a/b', 'review')).toBe(1);
        expect((await service.list('skill', 'github:a/b')).map((entry) => entry.key)).toEqual(['test']);
    });
});
