import { Module } from '@nestjs/common';
import { KnowledgeController } from './controllers/knowledge.controller';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeRepository } from './repositories/knowledge.repository';
import { KnowledgePluginsService } from './services/knowledge-plugins.service';
import { KnowledgeSourcesService } from './services/knowledge-sources.service';
import { KnowledgeSyncService } from './services/knowledge-sync.service';

/**
 * Knowledge (FEATURE)
 *
 * External knowledge bases agents can search: pages written by hand, websites and knowledge plugins, indexed (BM25 over
 * chunks) or searched live. PluginsModule and DatabaseModule are global.
 */
@Module({
    controllers: [KnowledgeController],
    providers: [KnowledgeRepository, KnowledgePluginsService, KnowledgeSyncService, KnowledgeSourcesService, KnowledgeService],
    exports: [KnowledgeService],
})
export class KnowledgeModule {}
