import { ChecksCardView } from './checks-card';
import { CommitsCardView } from './commits-card';
import { EnvironmentsCardView } from './environments-card';
import { JobCardView } from './job-card';
import { JobDraftCardView } from './job-draft-card';
import { JobsCardView } from './jobs-card';
import { InboxCardView } from './inbox-card';
import { KnowledgeCardView } from './knowledge-card';
import { ProposalCardView } from './proposal-card';
import { PullRequestCardView } from './pull-request-card';
import { PullRequestsCardView } from './pull-requests-card';
import { ReleasesCardView } from './releases-card';
import { StatsCardView } from './stats-card';
import { ProjectsCardView, type ProjectItem } from './projects-card';
import { RefusedCardView } from './refused-card';
import { SavedCardView } from './saved-card';
import type { AssistantCard } from './types';

export type { AssistantCard } from './types';
export type { ProjectItem } from './projects-card';
export { CardActionsProvider, useCardActions } from './context';

/** Draws what a tool found or did. Unknown card types (a newer server) draw nothing. */
/** `messageId` is the id of the tool message the card sits on: a proposal is answered with it. */
export function ToolCard({ card, onUseProject, messageId }: { card: AssistantCard; onUseProject?: ((item: ProjectItem) => void) | undefined; messageId?: string | undefined }) {
    switch (card.type) {
        case 'projects':
            return <ProjectsCardView card={card} onUse={onUseProject} />;
        case 'environments':
            return <EnvironmentsCardView card={card} />;
        case 'job':
            return <JobCardView card={card} />;
        case 'jobs':
            return <JobsCardView card={card} />;
        case 'knowledge':
            return <KnowledgeCardView card={card} />;
        case 'saved':
            return <SavedCardView card={card} />;
        case 'refused':
            return <RefusedCardView card={card} />;
        case 'pull_requests':
            return <PullRequestsCardView card={card} />;
        case 'pull_request':
            return <PullRequestCardView card={card} />;
        case 'commits':
            return <CommitsCardView card={card} />;
        case 'releases':
            return <ReleasesCardView card={card} />;
        case 'checks':
            return <ChecksCardView card={card} />;
        case 'inbox':
            return <InboxCardView card={card} />;
        case 'stats':
            return <StatsCardView card={card} />;
        case 'proposal':
            return <ProposalCardView card={card} messageId={messageId} />;
        case 'job_draft':
            return <JobDraftCardView card={card} messageId={messageId} />;
        default:
            return null;
    }
}
