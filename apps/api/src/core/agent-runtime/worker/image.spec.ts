import { describe, expect, it, vi } from 'vitest';
import { apiBuildSha, imageSourceSha, isMissingImageLookup, preflightImage, stalenessOf } from './image';
import { DockerWorkerRuntime } from './docker-worker-runtime.service';
import { FakeWorkerRuntime } from './fake-worker-runtime.service';

const imageLookup = { current: 'ok' as 'ok' | 'missing' | 'broken' };
vi.mock('./docker-client', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./docker-client')>()),
    createDockerClient: () => ({
        getImage: () => ({
            inspect: async () => {
                if (imageLookup.current === 'missing') throw Object.assign(new Error('(HTTP code 404) no such image'), { statusCode: 404 });
                if (imageLookup.current === 'broken') throw new Error('engine exploded');
                return { Config: { Labels: { 'agent-platform.source.sha': 'abc1234' } } };
            },
        }),
    }),
}));

describe('image labels', () => {
    it('reads a source sha from either label, and refuses anything that is not a sha', () => {
        expect(imageSourceSha({ 'agent-platform.source.sha': 'ABC1234' })).toBe('abc1234');
        expect(imageSourceSha({ 'org.opencontainers.image.revision': 'deadbeefcafe' })).toBe('deadbeefcafe');
        expect(imageSourceSha({ 'agent-platform.source.sha': 'main' })).toBeNull();
        expect(imageSourceSha({})).toBeNull();
        expect(imageSourceSha(null)).toBeNull();
    });

    it('takes the API build sha from the build environment only, never a guess', () => {
        expect(apiBuildSha({ AGENT_BUILD_SHA: 'abc1234' } as NodeJS.ProcessEnv)).toBe('abc1234');
        expect(apiBuildSha({ GIT_SHA: 'deadbeefcafe' } as NodeJS.ProcessEnv)).toBe('deadbeefcafe');
        expect(apiBuildSha({ AGENT_BUILD_SHA: 'not-a-sha' } as NodeJS.ProcessEnv)).toBeNull();
        expect(apiBuildSha({} as NodeJS.ProcessEnv)).toBeNull();
    });

    it('compares truncated and full shas, and says unknown when either side is missing', () => {
        expect(stalenessOf('abc1234', 'abc1234')).toBe('match');
        expect(stalenessOf('abc1234', 'abc1234def5678')).toBe('match');
        expect(stalenessOf('abc1234', '9999999')).toBe('mismatch');
        expect(stalenessOf(null, 'abc1234')).toBe('unknown');
        expect(stalenessOf('abc1234', null)).toBe('unknown');
    });
});

describe('image preflight', () => {
    it('fails with the build hint for a missing image, without creating anything', async () => {
        const runtime = new FakeWorkerRuntime();
        runtime.setImage('agent-platform-worker:native', { exists: false });
        const result = await preflightImage(runtime, 'agent-platform-worker:native');
        expect(result.ok).toBe(false);
        expect(result.ok ? '' : result.message).toContain('docker compose build worker-image-native');
        expect(await runtime.listManagedWorkers()).toEqual([]);
    });

    it('passes for an image that is on the engine', async () => {
        const runtime = new FakeWorkerRuntime();
        const result = await preflightImage(runtime, 'agent-platform-worker:native');
        expect(result.ok).toBe(true);
    });

    it('lets the create call report a missing image when the probe itself is unavailable', async () => {
        const runtime = { name: 'no-probe' } as unknown as FakeWorkerRuntime;
        await expect(preflightImage(runtime, 'img:1')).resolves.toMatchObject({ ok: true, inspection: null });
    });

    it('docker: distinguishes a missing image from an engine failure', async () => {
        const runtime = new DockerWorkerRuntime();
        imageLookup.current = 'ok';
        await expect(runtime.inspectImage('img:1')).resolves.toEqual({ image: 'img:1', exists: true, sourceSha: 'abc1234' });
        imageLookup.current = 'missing';
        await expect(runtime.inspectImage('img:1')).resolves.toEqual({ image: 'img:1', exists: false, sourceSha: null });
        imageLookup.current = 'broken';
        await expect(runtime.inspectImage('img:1')).rejects.toThrow('engine exploded');
        expect(isMissingImageLookup(Object.assign(new Error('x'), { statusCode: 404 }))).toBe(true);
        expect(isMissingImageLookup(Object.assign(new Error('x'), { statusCode: 500 }))).toBe(false);
    });
});
