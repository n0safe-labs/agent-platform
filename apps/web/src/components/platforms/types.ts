import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';

export type HostStatus = InferContractRouterOutputs<AppContract>['codeHost']['status'];
export type ConfigField = NonNullable<HostStatus['connect']>['fields'][number];
