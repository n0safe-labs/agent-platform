import { Module } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import { DockerWorkerRuntime } from './worker/docker-worker-runtime.service';
import { SwarmWorkerRuntime } from './worker/swarm-worker-runtime.service';
import { FakeWorkerRuntime } from './worker/fake-worker-runtime.service';
import { WORKER_RUNTIME } from './worker/worker-runtime.interface';
import { AgentSessionService } from './services/agent-session.service';
import { AgentRuntimeHealthService } from './services/agent-runtime-health.service';

/**
 * Agent Runtime (CORE)
 *
 * The explicit adapter boundary around agent-host communication and worker
 * provisioning. Feature modules depend on the abstractions exported here, never
 * on Docker or AHP directly.
 */
@Module({
    providers: [
        DockerWorkerRuntime,
        SwarmWorkerRuntime,
        FakeWorkerRuntime,
        AgentSessionService,
        AgentRuntimeHealthService,
        {
            provide: WORKER_RUNTIME,
            useFactory: (
                envService: EnvService,
                docker: DockerWorkerRuntime,
                swarm: SwarmWorkerRuntime,
                fake: FakeWorkerRuntime,
            ) => {
                const mode = envService.get('AGENT_WORKER_RUNTIME');
                if (mode === 'docker') return docker;
                if (mode === 'swarm') return swarm;
                return fake;
            },
            inject: [EnvService, DockerWorkerRuntime, SwarmWorkerRuntime, FakeWorkerRuntime],
        },
    ],
    exports: [
        WORKER_RUNTIME,
        AgentSessionService,
        AgentRuntimeHealthService,
        DockerWorkerRuntime,
        SwarmWorkerRuntime,
        FakeWorkerRuntime,
    ],
})
export class AgentRuntimeModule {}
