import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { mcpContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { McpService } from '../services/mcp.service';

/** MCP servers agent jobs can use. Administrators only: a server URL and token are credentials. */
@RequireRole('admin')
@Controller()
export class McpController {
    constructor(private readonly mcp: McpService) {}

    @Implement(mcpContract.list)
    list() {
        return implement(mcpContract.list).handler(async () => ({ servers: await this.mcp.list() }));
    }

    @Implement(mcpContract.save)
    save() {
        return implement(mcpContract.save).handler(async ({ input }) => ({ server: await this.mcp.save(input) }));
    }

    @Implement(mcpContract.remove)
    remove() {
        return implement(mcpContract.remove).handler(async ({ input }) => ({ removed: await this.mcp.remove(input.id) }));
    }

    @Implement(mcpContract.test)
    test() {
        return implement(mcpContract.test).handler(async ({ input }) => await this.mcp.test(input.id));
    }
}
