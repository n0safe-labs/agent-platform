import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { DocumentsRepository } from './documents.repository';
import { DocumentsService } from './documents.service';

/** Versioned JSON definitions shared by harnesses, workflows, skills, prompts, evaluations and templates. */
@Module({
    controllers: [DocumentsController],
    providers: [DocumentsRepository, DocumentsService],
    exports: [DocumentsService],
})
export class DocumentsModule {}
