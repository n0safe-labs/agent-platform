import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';

/** Types shared by the integration components. The card itself is `IntegrationCard`; its settings live in `IntegrationSheet`. */
export type Plugin = InferContractRouterOutputs<AppContract>['plugins']['list']['plugins'][number];
export type Platform = InferContractRouterOutputs<AppContract>['codeHost']['platforms']['platforms'][number];
export type Readiness = { ready: boolean; detail?: string };
export type CheckResult = InferContractRouterOutputs<AppContract>['plugins']['check'];
