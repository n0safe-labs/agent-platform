import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { Public } from '@/core/auth/decorators';
import { MetricsAuthGuard } from './metrics-auth.guard';
import { MetricsCollector } from './metrics.collector';
import { METRICS_CONTENT_TYPE } from './metrics';

/**
 * Prometheus scrape target (`GET /metrics`). `@Public()` hands auth to MetricsAuthGuard: the
 * global guard only knows sessions and API tokens, not the scraper's shared token.
 */
@Controller('metrics')
@Public()
@UseGuards(MetricsAuthGuard)
export class MetricsController {
    constructor(private readonly collector: MetricsCollector) {}

    @Get()
    @Header('Content-Type', METRICS_CONTENT_TYPE)
    @Header('Cache-Control', 'no-store')
    scrape(): Promise<string> {
        return this.collector.render();
    }
}
