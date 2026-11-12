/**
 * Work and code operations live on separate gateways because they can live on separate platforms: a Jira ticket
 * (work) can be solved in a GitHub repository (code). Core services inject the routers and ask for the gateway of the
 * job's `sourcePlugin` / `codePlugin`.
 */
export type { CodeGateway, PullRequestRef, RepoAccess, WorkGateway } from '@agent-platform/plugin-sdk';
export { CodeGateways, WorkGateways } from '@/core/plugins/plugin-gateway';
