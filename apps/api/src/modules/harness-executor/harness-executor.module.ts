import { Module } from '@nestjs/common';
import { DocumentsModule } from '@/modules/documents/documents.module';
import { HarnessExecutorController } from './harness-executor.controller';
import { HarnessExecutorService } from './harness-executor.service';

/** Compiles stored harness documents into job execution profiles, and previews them from the Studio. */
@Module({
    imports: [DocumentsModule],
    controllers: [HarnessExecutorController],
    providers: [HarnessExecutorService],
    exports: [HarnessExecutorService],
})
export class HarnessExecutorModule {}
