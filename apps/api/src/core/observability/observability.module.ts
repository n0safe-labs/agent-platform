import { Module } from '@nestjs/common';
import { AgentRuntimeModule } from '@/core/agent-runtime/agent-runtime.module';
import { MetricsAuthGuard } from './metrics-auth.guard';
import { MetricsCollector } from './metrics.collector';
import { MetricsController } from './metrics.controller';

/**
 * Observability (CORE): the Prometheus scrape surface.
 *
 * Add `ObservabilityModule` to `AppModule.imports` to serve `GET /metrics`.
 */
@Module({
    imports: [AgentRuntimeModule],
    controllers: [MetricsController],
    providers: [MetricsCollector, MetricsAuthGuard],
})
export class ObservabilityModule {}
