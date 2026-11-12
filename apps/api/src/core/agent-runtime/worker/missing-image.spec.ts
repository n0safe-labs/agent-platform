import { describe, expect, it, vi } from 'vitest';
import { isMissingImage, missingImageMessage } from './missing-image';

let failWith: unknown = null;
vi.mock('./docker-client', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./docker-client')>()),
    createDockerClient: () => ({
        createContainer: async () => {
            if (failWith) throw failWith;
            return { id: 'cid' };
        },
    }),
}));
const { DockerWorkerRuntime } = await import('./docker-worker-runtime.service');

const dockerError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const spec = (image: string) => ({ jobId: 'j', name: 'w', image, env: {}, networkName: 'workers' });

describe('a worker image that is not built', () => {
    it('is recognised only for a 404 "No such image", not for other Docker errors', () => {
        expect(isMissingImage(dockerError(404, '(HTTP code 404) no such container - No such image: agent-platform-worker:local'))).toBe(true);
        expect(isMissingImage(dockerError(404, 'no such container - No such network: x'))).toBe(false);
        expect(isMissingImage(dockerError(500, 'No such image'))).toBe(false);
        expect(isMissingImage(null)).toBe(false);
    });

    it('names the right build command for each image', () => {
        expect(missingImageMessage('agent-platform-worker:native')).toContain('docker compose build worker-image-native');
        expect(missingImageMessage('agent-platform-worker:local')).toContain('docker compose build worker-image');
        expect(missingImageMessage('registry.example.com/my-worker:1')).toContain('build or pull an image named registry.example.com/my-worker:1');
        expect(missingImageMessage('agent-platform-worker:native')).toContain('9router and OpenAI-compatible providers use the native image');
    });

    it('the Docker runtime turns Docker\'s bare 404 into that message, and leaves every other failure alone', async () => {
        failWith = dockerError(404, '(HTTP code 404) no such container - No such image: agent-platform-worker:native');
        await expect(new DockerWorkerRuntime().createWorker(spec('agent-platform-worker:native'))).rejects.toThrow(/not built on this machine.*docker compose build worker-image-native/s);
        failWith = dockerError(500, 'engine exploded');
        await expect(new DockerWorkerRuntime().createWorker(spec('agent-platform-worker:native'))).rejects.toThrow('engine exploded');
        failWith = null;
        await expect(new DockerWorkerRuntime().createWorker(spec('agent-platform-worker:native'))).resolves.toMatchObject({ workerId: 'cid' });
    });
});
