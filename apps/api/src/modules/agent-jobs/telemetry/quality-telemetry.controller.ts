import { Controller, Get, Header, Query } from '@nestjs/common';
import { QualityTelemetryService } from './quality-telemetry.service';

/**
 * Fleet quality reads for the quality page. Read-only; the global guard keeps them member-only.
 *
 * The contracts package owns the typed oRPC surface; these plain GET routes exist so the page can export CSV and read
 * aggregates without changing the shared contract index.
 */
@Controller('insights/quality')
export class QualityTelemetryController {
    constructor(private readonly quality: QualityTelemetryService) {}

    @Get('harness')
    harness(@Query('days') days?: string, @Query('repository') repository?: string) {
        return this.quality.harness(this.quality.window(days, repository));
    }

    @Get('failures')
    failures(@Query('days') days?: string, @Query('repository') repository?: string) {
        return this.quality.failures(this.quality.window(days, repository));
    }

    @Get('tools')
    tools(@Query('days') days?: string, @Query('repository') repository?: string) {
        return this.quality.tools(this.quality.window(days, repository));
    }

    @Get('metrics')
    metrics(@Query('days') days?: string, @Query('repository') repository?: string) {
        return this.quality.metrics(this.quality.window(days, repository));
    }

    @Get('metrics.csv')
    @Header('Content-Type', 'text/csv; charset=utf-8')
    @Header('Content-Disposition', 'attachment; filename="quality-metrics.csv"')
    @Header('Cache-Control', 'no-store')
    async csv(@Query('days') days?: string, @Query('repository') repository?: string): Promise<string> {
        const { report } = await this.quality.metrics(this.quality.window(days, repository));
        return report.csv;
    }

    @Get('flaky-checks')
    flakyChecks(@Query('days') days?: string, @Query('repository') repository?: string) {
        return this.quality.flakyChecks(this.quality.window(days, repository));
    }
}
