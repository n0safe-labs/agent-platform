import { Module } from '@nestjs/common';
import { DocumentsModule } from '@/modules/documents/documents.module';
import { HarnessExecutorService } from './harness-executor.service';

/** Compiles stored harness documents into job execution profiles. No controller yet: callers use the service. */
@Module({
    imports: [DocumentsModule],
    providers: [HarnessExecutorService],
    exports: [HarnessExecutorService],
})
export class HarnessExecutorModule {}
