import type { ContractRouterClient } from '@orpc/contract';
import { createTanstackQueryUtils } from '@orpc/tanstack-query';
import { actionsContract } from '@agent-platform/api-contracts/modules/actions';
import { client } from '@/lib/api';

/**
 * The actions contract is registered on the API by the app shell; typing it from its own module keeps this feature
 * compiling before that barrel change lands. Runtime calls use the same oRPC link as the rest of the dashboard.
 */
const actionsClient = (client as unknown as ContractRouterClient<{ actions: typeof actionsContract }>).actions;

export const actionsApi = createTanstackQueryUtils(actionsClient);
