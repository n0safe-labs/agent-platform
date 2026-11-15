import { Module } from '@nestjs/common';
import { DocumentsModule } from '@/modules/documents/documents.module';
import { SkillsService } from './skills.service';
import { SkillsController } from './skills.controller';

/**
 * Skills registry (FEATURE): versioned skill definitions, per-project bindings, SKILL.md import/export, dependency resolution,
 * autocomplete and pure test-case evaluation. Import this module where skills are consumed.
 */
@Module({
    imports: [DocumentsModule],
    controllers: [SkillsController],
    providers: [SkillsService],
    exports: [SkillsService],
})
export class SkillsModule {}
