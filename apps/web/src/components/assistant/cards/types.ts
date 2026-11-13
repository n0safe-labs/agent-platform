import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';

type Outputs = InferContractRouterOutputs<AppContract>;
export type AssistantMessage = Outputs['assistant']['messages']['messages'][number];
export type AssistantConversation = Outputs['assistant']['messages']['conversation'];
export type AssistantCard = NonNullable<NonNullable<AssistantMessage['tool']>['card']>;
