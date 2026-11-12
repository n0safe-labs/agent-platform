import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { linksContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import type { AgentPlatformLinkRow } from '@/config/drizzle/schema';
import { PlatformLinksService } from '../services/platform-links.service';
import { LINK_CAPABILITIES, type LinkCapability } from '../utils/platform-links';

const view = (row: AgentPlatformLinkRow) => ({
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    position: row.position,
    sourcePlugin: row.sourcePlugin,
    sourcePattern: row.sourcePattern,
    targetPlugin: row.targetPlugin,
    targetPattern: row.targetPattern,
    capabilities: row.capabilities.filter((c): c is LinkCapability => (LINK_CAPABILITIES as readonly string[]).includes(c)),
    roles: row.roles,
    kinds: row.kinds,
    labels: row.labels,
    updatedAt: row.updatedAt.toISOString(),
});

/** Links between platforms. Members can read them (the pickers need them); only administrators change them. */
@Controller()
export class LinksController {
    constructor(private readonly links: PlatformLinksService) {}

    @Implement(linksContract.list)
    list() {
        return implement(linksContract.list).handler(async () => ({ links: (await this.links.listRows()).map(view) }));
    }

    @RequireRole('admin')
    @Implement(linksContract.create)
    create() {
        return implement(linksContract.create).handler(async ({ input }) => ({ link: view(await this.links.create(input, actorLabel())) }));
    }

    @RequireRole('admin')
    @Implement(linksContract.update)
    update() {
        return implement(linksContract.update).handler(async ({ input }) => {
            const { id, ...rest } = input;
            return { link: view(await this.links.update(id, rest, actorLabel())) };
        });
    }

    @RequireRole('admin')
    @Implement(linksContract.remove)
    remove() {
        return implement(linksContract.remove).handler(async ({ input }) => ({ removed: await this.links.remove(input.id) }));
    }

    @Implement(linksContract.reachable)
    reachable() {
        return implement(linksContract.reachable).handler(async ({ input }) => ({
            targets: await this.links.reachable({ sourcePlugin: input.sourcePlugin, scope: input.sourceScope, role: input.role, kind: input.kind }, input.capability),
        }));
    }
}
