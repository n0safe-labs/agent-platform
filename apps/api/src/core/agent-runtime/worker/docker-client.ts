import Docker from 'dockerode';
import { existsSync } from 'fs';

/** Docker Engine client from the environment (TCP host, local socket, or defaults). */
export function createDockerClient(): Docker {
    if (process.env.DOCKER_HOST) {
        return new Docker({
            host: process.env.DOCKER_HOST,
            port: process.env.DOCKER_PORT ? Number.parseInt(process.env.DOCKER_PORT, 10) : undefined,
        });
    }
    if (existsSync('/var/run/docker.sock')) return new Docker({ socketPath: '/var/run/docker.sock' });
    return new Docker();
}

export const INSTANCE_LABEL = 'agent-platform.instance';

/**
 * Identifies THIS controller instance. Workers are labelled with it and only workers
 * carrying the same id are listed (and therefore reaped), so several controllers
 * sharing one Docker engine never clean up each other's workers.
 */
export function instanceId(): string {
    return (process.env.AGENT_INSTANCE_ID || 'default').trim() || 'default';
}
