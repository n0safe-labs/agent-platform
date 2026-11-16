import type { FieldOptionsResult } from './config';
import type { PluginContext } from './context';
import type {
    BotIdentity,
    HostEvent,
    HostIdentity,
    HostStatus,
    NameCheck,
    Person,
    ProjectRef,
    RegistrationStart,
    SyncResult,
    TargetType,
    WorkItem,
    WorkScopeInfo,
} from './events';
import type { PluginHttpRequest, PluginHttpResponse } from './http';
import type { ConfigField, PluginManifest } from './manifest';

/** Platform-specific hint for picking credentials (a GitHub installation id). Opaque to the core. */
export type ScopeHint = string | number | null | undefined;

export interface RepoAccess {
    cloneUrl: string;
    /** Environment for git (auth header config). Contains secrets: never log. */
    gitEnv: Record<string, string>;
    /** Values to redact from any error text. */
    secrets: string[];
    defaultBranch?: string | null;
}

export interface PullRequestRef {
    number: number;
    url: string;
}

/** A repository on a code host. */
export interface CodeRepository {
    fullName: string;
    private: boolean;
    defaultBranch: string | null;
}

/** How serious a review finding is, worst first. */
export const REVIEW_SEVERITIES = ['critical', 'major', 'minor', 'info'] as const;
export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];

/** One actionable problem found in the change under review. */
export interface ReviewFinding {
    severity: ReviewSeverity;
    title: string;
    /** What is wrong, and why it matters. Markdown. */
    body: string;
    /** Repository-relative path the finding is about. */
    file: string;
    /** Line in the NEW file; without it the finding only appears in the summary. */
    line?: number;
    /** A concrete edit the author can apply. */
    suggestion?: string;
}

/** What a review run reports. `failure` means at least one finding blocks the change. */
export interface ReviewReport {
    summary: string;
    findings: ReviewFinding[];
    conclusion: ReviewConclusion;
}

export type ReviewConclusion = 'success' | 'neutral' | 'failure';

/** How a code host shows a review: a summary with inline annotations, plus a check other tools can require. */
export interface ReviewPublisher {
    /** The change under review, as a unified diff, with both ends pinned to commits. */
    diff?(
        repositoryFullName: string,
        number: number,
        hint?: ScopeHint,
    ): Promise<{ baseSha: string | null; headSha: string | null; patch: string; truncated: boolean }>;
    /**
     * The change between two points of history, or a list of commits, as one unified diff. Used to review a release, a range or
     * a set of commits, which are not a pull request. Both ends are pinned to commits; `commits` lists what the range holds.
     */
    rangeDiff?(
        repositoryFullName: string,
        input: { base: string; head: string } | { shas: string[] },
        hint?: ScopeHint,
    ): Promise<{ baseSha: string | null; headSha: string | null; patch: string; truncated: boolean; commits: Array<{ sha: string; message: string; author: string }> }>;
    /** The release published just before `tag`, to review a release against. Null when there is none. */
    previousRelease?(repositoryFullName: string, tag: string, hint?: ScopeHint): Promise<string | null>;
    /** Post the review on the change. Never throws for a finding that cannot be attached to a line. */
    publishReview(
        repositoryFullName: string,
        input: { number: number; commitSha?: string | null; report: ReviewReport },
        hint?: ScopeHint,
    ): Promise<{ url: string | null; inline: number }>;
    /** Create or update the review's status check. Best effort: a host without checks skips it. */
    setCheck?(
        repositoryFullName: string,
        input: {
            name: string;
            commitSha: string;
            status: 'queued' | 'in_progress' | 'completed';
            conclusion?: ReviewConclusion | 'cancelled' | null;
            summary: string;
            detailsUrl?: string | null;
            /** Update this check instead of creating another one. */
            id?: number | null;
        },
        hint?: ScopeHint,
    ): Promise<number | null>;
}

/** The code half: where the bot clones from, pushes to and opens pull requests. */
export interface CodeGateway {
    /** The ref holding a change's head commit, for fetching it (default GitHub's `refs/pull/<n>/head`; GitLab `refs/merge-requests/<n>/head`). */
    changeRef?(number: number): string;
    /** Credentials for cloning (`read`) or pushing (`write`) one repository. */
    access(repositoryFullName: string, mode: 'read' | 'write', hint?: ScopeHint): Promise<RepoAccess>;
    findOpenPullRequest(repositoryFullName: string, head: string, hint?: ScopeHint): Promise<PullRequestRef | null>;
    createPullRequest(
        repositoryFullName: string,
        input: { title: string; head: string; base: string; body: string; draft: boolean; reviewers?: string[]; labels?: string[] },
        hint?: ScopeHint,
    ): Promise<PullRequestRef>;
    /** Present when reviews can be published where they belong, instead of only as a comment. */
    review?: ReviewPublisher;
    /** Present when the host can answer read-only questions about a repository (pull requests, commits, releases, branches, checks). */
    insight?: CodeInsight;
}

export type InsightChecksState = 'success' | 'failure' | 'pending' | 'none';

export interface InsightPullRequestSummary {
    number: number;
    title: string;
    author: string;
    state: 'open' | 'closed' | 'merged';
    draft: boolean;
    /** ISO time of the last update. */
    updatedAt: string;
    url: string;
    headRef: string;
    baseRef: string;
    /** Combined state of the checks on the head commit; null when the host did not say. */
    checks: InsightChecksState | null;
    labels: string[];
}

export interface InsightPullRequestDetail extends InsightPullRequestSummary {
    body: string;
    additions: number | null;
    deletions: number | null;
    changedFiles: number | null;
    commits: number | null;
    headSha: string | null;
    baseSha: string | null;
    mergeable: boolean | null;
    reviewers: string[];
}

export interface InsightCommit {
    sha: string;
    message: string;
    author: string;
    date: string;
    url: string;
}

export interface InsightRelease {
    tag: string;
    name: string;
    date: string;
    prerelease: boolean;
    url: string;
}

export interface InsightCheckItem {
    name: string;
    status: 'success' | 'failure' | 'pending' | 'skipped';
    url: string | null;
    summary: string | null;
}

export interface InsightChecksReport {
    ref: string;
    state: InsightChecksState;
    items: InsightCheckItem[];
}

/** Read-only repository insight a code host can offer; mirrors `Insights` of the API's insights module without `codePlugin`. Single page only. */
export interface CodeInsight {
    listPullRequests(input: { repository: string; state?: 'open' | 'closed' | 'all'; limit?: number; author?: string; query?: string }, hint?: ScopeHint): Promise<InsightPullRequestSummary[]>;
    getPullRequest(input: { repository: string; number: number }, hint?: ScopeHint): Promise<InsightPullRequestDetail | null>;
    listCommits(input: { repository: string; ref?: string; limit?: number; since?: string; path?: string }, hint?: ScopeHint): Promise<InsightCommit[]>;
    listReleases(input: { repository: string; limit?: number }, hint?: ScopeHint): Promise<InsightRelease[]>;
    listBranches(input: { repository: string; query?: string; limit?: number }, hint?: ScopeHint): Promise<string[]>;
    checksFor(input: { repository: string; ref: string }, hint?: ScopeHint): Promise<InsightChecksReport | null>;
}

/**
 * The conversation half: where people ask for work and where the bot answers. `scope` is a repository or a project.
 * `kind` says whether `number` is an issue or a pull/merge request: hosts that number them separately (GitLab) need it;
 * it is absent when the caller does not know (treat as an issue).
 */
export interface WorkGateway {
    /** Create or update the single comment carrying `marker` (idempotent across retries). Returns its id. */
    upsertComment(scope: string, number: number, marker: string, body: string, hint?: ScopeHint, kind?: TargetType): Promise<number | null>;
    /** React to the item or to a comment (👀 on a request means "seen"). Best effort; platforms without reactions do nothing. */
    react(
        scope: string,
        target: { issueNumber: number; commentId?: number },
        reaction: 'eyes' | 'rocket' | '+1' | 'confused' | 'hooray',
        hint?: ScopeHint,
        kind?: TargetType,
    ): Promise<void>;
    createIssue(scope: string, input: { title: string; body: string }, hint?: ScopeHint): Promise<{ number: number; url: string }>;
    /** The item's current status in the platform's own words ("Open", "In progress", "opened"), or null when unknown. */
    itemStatus?(scope: string, number: number, hint?: ScopeHint, kind?: TargetType): Promise<string | null>;
    getIssue(scope: string, number: number, hint?: ScopeHint, kind?: TargetType): Promise<{
        title: string;
        body: string;
        labels?: string[];
        /** The epic this item belongs to (its key), when the platform has epics. */
        epic?: string | null;
        /** The parent item (an epic, a story), when there is one. */
        parent?: string | null;
        /** Boards the item's project is shown on (names), for settings scoped to a board. */
        boards?: string[];
        /**
         * Everything the item belongs to, by dimension id (see {@link WorkDimension}): `{ project: ['PORTAL'], epic: ['PORTAL-12'],
         * component: ['Checkout'] }`. Settings scoped to a dimension match against these values.
         */
        context?: Record<string, string[]>;
    } | null>;
    /** How people write a reference to an item: GitHub `owner/name#7`, Jira `PROJ-7`. */
    formatRef(scope: string, number: number): string;
}

/** Both halves, for platforms (and tests) that provide both from one object. */
export type RepositoryGateway = CodeGateway & WorkGateway;

export interface WebhookDelivery {
    headers: Record<string, string | undefined>;
    rawBody: string;
    /** Query string of the delivery URL (some platforms authenticate with a token in it). */
    query?: Record<string, string>;
}

export class WebhookAuthError extends Error {
    constructor(message = 'invalid signature') {
        super(message);
        this.name = 'WebhookAuthError';
    }
}

export class WebhookFormatError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WebhookFormatError';
    }
}

/** A step of a connect form: a titled group of its fields, so a long form reads as a short path. */
export interface FieldGroup {
    title: string;
    /** What this step is for and, above all, what has to be done on the platform itself. */
    description?: string;
    /** Keys of `fields` shown in this step. */
    keys: string[];
    /** Collapsed by default: nothing here is needed to get started. */
    optional?: boolean;
}

/**
 * Use a bot account that already exists on the platform (a GitHub App someone created, a Jira service account)
 * instead of registering a new one. The dashboard renders `fields` as a form and shows `instructions` first: what to
 * set on the existing account so it works with this platform.
 */
export interface ExistingBotConnector {
    fields: ConfigField[];
    /** The form as numbered steps. Fields in no group are shown after the last step. */
    groups?: FieldGroup[];
    /** Plain steps for the operator, computed from the platform's URLs. */
    instructions(ctx: PluginContext): Promise<string[]> | string[];
    /** Verify the credentials with the platform BEFORE storing them. Throws a user-readable error when they are wrong. */
    submit(ctx: PluginContext, values: Record<string, string>): Promise<{ bot: BotIdentity; warnings: string[] }>;
    /**
     * Optional: find an existing account from what the operator knows (a name, a link) and say what to pre-fill, so
     * nobody has to hunt for an id. Only public information may be used here: nothing is stored.
     */
    lookup?(ctx: PluginContext, ref: string): Promise<AccountLookup>;
    /** Optional standing links for the form (for example the platform's own list of the operator's accounts). */
    links?(ctx: PluginContext): Array<{ label: string; url: string }>;
}

/** What `lookup` found. */
export interface AccountLookup {
    /** Form values to pre-fill, keyed like `ExistingBotConnector.fields`. */
    values: Record<string, string>;
    /** One plain sentence: what was found. */
    summary: string;
    /** Where the operator does the part only they can do on the platform (generate a key...). */
    links: Array<{ label: string; url: string }>;
}

/**
 * Replace the credentials of the bot that is ALREADY connected (a lost or leaked private key). The dashboard renders
 * `fields` (typically one file upload) after showing `instructions` and `links`.
 */
export interface CredentialRotation {
    fields: ConfigField[];
    instructions(ctx: PluginContext): Promise<string[]> | string[];
    /** Links to where the new credential is generated on the platform (they depend on the connected account). */
    links(ctx: PluginContext): Promise<Array<{ label: string; url: string }>>;
    /** Verify the new credentials with the platform BEFORE replacing the old ones; the old ones stay if this throws. */
    submit(ctx: PluginContext, values: Record<string, string>): Promise<{ bot: BotIdentity; warnings: string[] }>;
}

/**
 * One way a platform lets work be grouped, as that platform calls it. Jira has projects, boards, epics, sprints,
 * components and issue types; GitHub has organizations, repositories, Projects boards and milestones; GitLab has groups,
 * projects and milestones. Settings can be scoped to any of them, so the dashboard offers exactly what the platform has,
 * in its own words, and never a "board" for a platform that has none.
 *
 * `id` is a shared vocabulary (organization, group, project, board, milestone, epic, sprint, component, issue-type,
 * label) so the same word means the same thing everywhere; `rank` orders them from broad to specific, and the most
 * specific setting wins when several apply to one item.
 */
export interface WorkDimension {
    id: string;
    /** What the platform calls it: "Jira project", "Repository", "Projects board". */
    label: string;
    /** One sentence for the person choosing it. */
    hint: string;
    /** A typical value, shown as a placeholder. */
    example: string;
    /** Broad to specific: lower is broader. */
    rank: number;
}

/** The ranks of the shared vocabulary, for platforms and for ids a platform did not rank itself. */
export const DIMENSION_RANKS: Readonly<Record<string, number>> = {
    organization: 10,
    group: 10,
    project: 20,
    repository: 25,
    board: 30,
    milestone: 40,
    epic: 50,
    sprint: 55,
    component: 60,
    'issue-type': 65,
    label: 70,
};

export const dimensionRank = (id: string): number => DIMENSION_RANKS[id] ?? 100;

/**
 * Work source facet: where work comes from. Tickets/issues/PRs, the people who can ask for work, the labels and
 * projects that policies filter on, and the webhooks that announce new requests.
 */
export interface WorkSourceFacet {
    gateway: WorkGateway;
    /** The ways this platform groups work (see {@link WorkDimension}). Absent: just `project`, the work scope itself. */
    dimensions?: readonly WorkDimension[];
    /**
     * Values worth offering for a dimension, for pickers. `scope` narrows to one project or repository when the platform
     * needs it (a Jira project's epics). Best effort: an empty list means "type it".
     */
    dimensionValues?(ctx: PluginContext, dimension: string, scope?: string): Promise<Array<{ value: string; label?: string }>>;
    /** Verify the delivery (throw WebhookAuthError) and translate it into platform events. */
    handleWebhook(ctx: PluginContext, delivery: WebhookDelivery): Promise<HostEvent[]>;
    /** Places work can come from (repositories, projects) that the bot can currently see. */
    listScopes(ctx: PluginContext): Promise<WorkScopeInfo[]>;
    listPeople(ctx: PluginContext): Promise<Person[]>;
    verifyPerson?(ctx: PluginContext, id: number | string): Promise<Person>;
    listWorkItems(ctx: PluginContext, scope: string, kind: TargetType): Promise<WorkItem[]>;
    /**
     * Bounded search of work items in the platform's own index. Permission-aware: what it could not search (a missing
     * permission, a scope it skipped) goes in `notes` instead of failing the whole search.
     */
    search?(ctx: PluginContext, input: { query: string; limit?: number }): Promise<PlatformWorkSearchResult>;
    listLabels(ctx: PluginContext, scope: string): Promise<string[]>;
    /** Create the labels the bot reacts to, where the platform has them. */
    ensureLabels?(ctx: PluginContext, scope: string): Promise<{ created: string[]; existing: string[] }>;
    /** Boards/projects of the platform (policies can be defined per project). */
    listProjects?(ctx: PluginContext): Promise<ProjectRef[]>;
    /** Projects an item belongs to. */
    projectsOfItem?(ctx: PluginContext, scope: string, number: number, kind: TargetType): Promise<ProjectRef[]>;
}

/** Code host facet: repositories the bot can clone, push to and open pull requests on. */
export interface CodeHostFacet {
    gateway: CodeGateway;
    listRepositories(ctx: PluginContext): Promise<CodeRepository[]>;
    listBranches(ctx: PluginContext, repositoryFullName: string): Promise<string[]>;
}

/** What a platform plugin understood a link to: the work scope (and code repository) it belongs to, and the thing it points at. */
export interface ResolvedUrl {
    /** The work scope on this platform (`owner/repo`, a project key). */
    scope: string;
    /** The code repository, when it differs from the scope or the link names one. */
    repository?: string;
    target: {
        type: 'ticket' | 'pull_request' | 'release' | 'range' | 'commits' | 'repository';
        number?: number;
        tag?: string;
        base?: string;
        head?: string;
        shas?: string[];
        ref?: string;
    };
}

/**
 * A platform the bot has an account on (GitHub, Jira, GitLab...). It owns the account: onboarding, identity, the
 * browser routes the platform redirects to, sign-in. What it can be used for is declared in its manifest
 * (`provides`) and implemented by the matching facet.
 */
export interface PlatformOperationsOverview {
    repository: string;
    actions: Array<{ id: number; name: string; status: string; conclusion: string | null; url: string | null; createdAt: string; /** Which try of the run this row is (GitHub `run_attempt`, 1 for the first). */ attempt: number }>;
    deployments: Array<{ id: number; environment: string; ref: string; state: string; url: string | null; createdAt: string }>;
    releases: Array<{ tag: string; name: string; publishedAt: string | null; url: string }>;
    security: { dependabot: number | null; codeScanning: number | null; secretScanning: number | null; notes: string[]; dependabotAlerts: Array<{ number: number; packageName: string; severity: string; summary: string; url: string | null }>; codeScanningAlerts: Array<{ number: number; rule: string; severity: string; description: string; url: string | null }>; secretScanningAlerts: Array<{ number: number; secretType: string; validity: string; url: string | null }> };
}

/** One job of an Actions workflow run, with the status of each of its steps. */
export interface PlatformWorkflowJob {
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    startedAt: string | null;
    completedAt: string | null;
    url: string | null;
    steps: Array<{ number: number; name: string; status: string; conclusion: string | null }>;
}

/** One check run on a ref (a commit, a branch, or a pull request's head). */
export interface PlatformCheckRun {
    /** Host id of the run, needed to read its annotations. */
    id: number;
    name: string;
    /** `queued`, `in_progress` or `completed`. */
    state: string;
    conclusion: string | null;
    url: string | null;
    summary: string | null;
}

/** One inline annotation a check run attached to a file. */
export interface PlatformCheckAnnotation {
    file: string;
    /** First line the annotation covers. */
    line: number;
    /** Last line it covers (`line` for a single-line annotation). */
    endLine: number;
    /** The host's own level: `notice`, `warning` or `failure`. */
    level: string;
    title: string | null;
    message: string;
}

/** Annotations of one check run, first page only. */
export interface PlatformCheckAnnotations {
    checkRunId: number;
    /** How many annotations this page holds; hosts cap a page at 100. */
    total: number;
    annotations: PlatformCheckAnnotation[];
    notes: string[];
}

/** A bounded excerpt of the log of the job that failed in a workflow run. */
export interface PlatformFailedJobLogs {
    /** Null when the run has no failed job (everything passed or is still running). */
    jobId: number | null;
    jobName: string | null;
    jobUrl: string | null;
    /** The tail of the log, at most `maxChars` characters. */
    excerpt: string;
    truncated: boolean;
    notes: string[];
}

/** One review submitted on a pull request. */
export interface PlatformPullRequestReview {
    /** The pull request the review belongs to. */
    number: number;
    title: string;
    author: string;
    /** The host's vocabulary (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`...). */
    state: string;
    submittedAt: string | null;
    /** First few hundred characters of the review body. */
    body: string;
    url: string;
}

/** Someone an issue or pull request can be assigned to. */
export interface PlatformAssignableUser {
    login: string;
    avatarUrl: string | null;
}

/** One milestone of a repository. */
export interface PlatformMilestone {
    number: number;
    title: string;
    /** `open` or `closed`. */
    state: string;
    dueOn: string | null;
}

/** An open issue as the triage panel shows it: what it carries, who owns it and how old it is. */
export interface PlatformTriageItem {
    number: number;
    title: string;
    url: string;
    author: string | null;
    labels: string[];
    assignees: string[];
    /** When the issue was opened (the panel turns it into an age). */
    createdAt: string;
    updatedAt: string;
}

/** A field of a Projects (v2) board: single-select, free text, number, date or iteration. */
export interface PlatformProjectField {
    id: string;
    name: string;
    /** `single-select` | `text` | `number` | `date` | `iteration` | `other`. */
    type: string;
    /** Options of a single-select field. Empty for other kinds. */
    options: Array<{ id: string; name: string }>;
    /** Iterations of an iteration field. */
    iterations?: Array<{ id: string; title: string; startDate: string; duration: number }>;
}

/** The value written to one Projects (v2) field. Exactly one key is set, matching the field's type. */
export type PlatformProjectFieldValue = { optionId: string } | { iterationId: string } | { text: string } | { number: number } | { date: string };

/** A Projects (v2) board of the repository owner, reduced to what the board UI shows. */
export interface PlatformProjectBoard {
    id: string;
    title: string;
    url: string;
    owner: string;
    fields: PlatformProjectField[];
}

/** One comment inside a pull request review thread. */
export interface PlatformReviewThreadComment {
    id: string;
    databaseId: number | null;
    author: string;
    body: string;
    createdAt: string | null;
    url: string | null;
}

/** One inline review thread of a pull request. */
export interface PlatformReviewThread {
    id: string;
    path: string;
    line: number | null;
    resolved: boolean;
    outdated: boolean;
    comments: PlatformReviewThreadComment[];
}

/** A duplicate-issue suggestion scored by text overlap. */
export interface PlatformDuplicateIssue {
    number: number;
    title: string;
    url: string;
    /** 0 to 1: token overlap of title and body. */
    score: number;
    confidence: 'high' | 'medium' | 'low';
    sharedTerms: string[];
    updatedAt: string;
}

/** CODEOWNERS rules read from a ref, with the owners of the files in question. */
export interface PlatformCodeOwners {
    ref: string;
    /** File the rules came from; null when no CODEOWNERS file exists at that ref. */
    source: string | null;
    missing: boolean;
    files: string[];
    /** Owners of the matched files, deduplicated, in rule order. Teams keep their `org/team` form. */
    owners: string[];
    rules: Array<{ pattern: string; owners: string[] }>;
    /** True when only the first page of changed files was read. */
    truncated: boolean;
    notes: string[];
}

/** A discussion that is unanswered or old, for triage. */
export interface PlatformDiscussionTriage {
    number: number;
    title: string;
    url: string;
    category: string;
    comments: number;
    answered: boolean;
    isQuestion: boolean;
    createdAt: string;
    updatedAt: string;
    ageDays: number;
}

/** Outcome of re-parsing one stored webhook delivery. */
export interface PlatformWebhookReplay {
    deliveryId: string;
    event: string;
    action: string | null;
    deliveredAt: string | null;
    /** One line about what the payload carries (repository, title, sender). */
    payloadSummary: string;
    events: Array<{ type: string; summary: string }>;
    notes: string[];
}

/** One Actions workflow that can be dispatched by hand. */
export interface PlatformWorkflow {
    id: number;
    name: string;
    /** Repository-relative path, e.g. `.github/workflows/release.yml`. */
    path: string;
    /** `active` or `disabled_manually`. */
    state: string;
}

/** One release of a repository, with the part of its state people act on. */
export interface PlatformRelease {
    tag: string;
    name: string;
    draft: boolean;
    prerelease: boolean;
    publishedAt: string | null;
    url: string;
}

/** One field an issue form asks the author to fill in. */
export interface PlatformIssueTemplateField {
    /** The form field id (`version`, `steps`); what `fields` is keyed by when creating an issue. */
    id: string;
    label: string;
    /** `input`, `textarea`, `dropdown` or `checkboxes`. */
    type: string;
    required: boolean;
    description: string | null;
    options: string[];
}

/** A repository issue template: a markdown template or an issue form. */
export interface PlatformIssueTemplate {
    /** The template file name (`bug.yml`), which is what creating an issue names. */
    id: string;
    name: string;
    description: string | null;
    /** Title the template proposes; the author can replace it. */
    title: string | null;
    labels: string[];
    /** Form fields. Empty for a markdown template, whose body is already written. */
    fields: PlatformIssueTemplateField[];
    /** Markdown body of a markdown template. */
    body: string;
}

/** Whether a pull request will merge by itself, and how. */
export interface PlatformAutoMergeState {
    number: number;
    enabled: boolean;
    /** `merge`, `squash` or `rebase`, in the host's own words. */
    method: string | null;
    /** Who turned it on. */
    enabledBy: string | null;
    /** The host's own mergeability answer; null while it is still computing. */
    mergeable: boolean | null;
    notes: string[];
}

/** Read-only summary of a branch's protection rule. */
export interface PlatformBranchProtection {
    branch: string;
    protected: boolean;
    requiredChecks: { strict: boolean; contexts: string[] };
    requiredReviews: { count: number; dismissStale: boolean; requireCodeOwners: boolean; requireLastPushApproval: boolean } | null;
    enforceAdmins: boolean;
    /** Who may push when the rule restricts pushes; null when it does not restrict them. */
    restrictions: { users: string[]; teams: string[]; apps: string[] } | null;
    allowForcePushes: boolean | null;
    requiredLinearHistory: boolean | null;
    notes: string[];
}

/** One approval rule of a merge request. */
export interface PlatformApprovalRule {
    id: number | null;
    name: string;
    approvalsRequired: number;
    approvedBy: string[];
    /** Users and groups the rule accepts an approval from. */
    eligible: string[];
    /** Approvals the rule still needs. */
    remaining: number;
}

/** Approval rules and current approvals of one merge request. */
export interface PlatformApprovalSummary {
    number: number;
    approvalsRequired: number;
    approvalsLeft: number;
    approvedBy: string[];
    rules: PlatformApprovalRule[];
    notes: string[];
}

/** The permission keys the dashboard shows per repository. `projects` maps to the host's Projects (v2) grant. */
export const CODE_PERMISSION_KEYS = ['contents', 'issues', 'pull_requests', 'actions', 'projects'] as const;
export type CodePermissionKey = (typeof CODE_PERMISSION_KEYS)[number];

/** Effective App permission for one repository, and what is missing for the features this platform offers. */
export interface PlatformRepositoryPermissions {
    repository: string;
    installationId: number;
    private: boolean;
    /** Effective level per key (`read`, `write`, `admin`) or null when the App has none. */
    permissions: Record<CodePermissionKey, string | null>;
    /** What the App cannot do on this repository, with the feature it blocks. */
    missing: Array<{ permission: string; effect: string }>;
    notes: string[];
}

export interface PlatformPermissionMatrix {
    repositories: PlatformRepositoryPermissions[];
    /** What applies to every row: the App was not read, a grant is account-wide, ... */
    notes: string[];
}

export type PlatformItemRelation = 'parent' | 'sub-issue' | 'cross-reference' | 'linked';

/** One issue or pull request in a relationship graph. */
export interface PlatformItemGraphNode {
    /** Unambiguous reference: `owner/name#7`. */
    ref: string;
    number: number | null;
    title: string;
    url: string;
    kind: TargetType;
    state: string | null;
}

export interface PlatformItemGraphEdge {
    from: string;
    to: string;
    relation: PlatformItemRelation;
    /** What the host calls the relation when it is more specific ("blocked by", "link"). */
    label?: string;
}

/** Read-only relationships of one issue or pull request: parent, sub-issues, cross-references and links. */
export interface PlatformItemGraph {
    repository: string;
    item: PlatformItemGraphNode;
    nodes: PlatformItemGraphNode[];
    edges: PlatformItemGraphEdge[];
    notes: string[];
}

/** One deployment of a repository, with the state of its latest status. */
export interface PlatformDeployment {
    id: number;
    environment: string;
    ref: string;
    /** The latest deployment status (`success`, `failure`, `in_progress`, `queued`...) or `pending` when none was reported. */
    state: string;
    url: string | null;
    createdAt: string;
}

/** One item of a cross-platform work search. */
export interface PlatformWorkSearchHit {
    /** The work scope on its platform (a repository full name, a Jira project key, a Linear team key). */
    scope: string;
    number: number;
    title: string;
    url: string;
    kind: 'issue' | 'pull_request';
    state: string | null;
    updatedAt: string | null;
}

export interface PlatformWorkSearchResult {
    items: PlatformWorkSearchHit[];
    /** What the search could not include: a missing permission, a scope it skipped. Shown next to the results. */
    notes: string[];
}

/** The permission request wizard for one repository/project (or the whole account). */
export interface PlatformPermissionRequest {
    scope: string | null;
    granted: string[];
    gaps: Array<{ permission: string; effect: string }>;
    /** What to do on the platform, in order; `url` opens the page where it is done. */
    steps: Array<{ title: string; detail: string; url: string | null }>;
    notes: string[];
}

/** One status a ticket can move to through a workflow transition. */
export interface PlatformTransition {
    id: string;
    name: string;
    /** The status the transition leads to, in the platform's words. */
    to: string | null;
}

/** Auth and permission state of a connected platform; the core adds webhook and error details around it. */
export interface PlatformHealthReport {
    auth: { ok: boolean; message: string };
    permissions: { granted: string[]; gaps: Array<{ permission: string; effect: string }> };
    notes: string[];
}

/** Outcome of one action of an applied triage (a label, the assignee, the priority). */
export interface PlatformTriageResult {
    action: 'priority' | 'label' | 'assignee';
    target: string;
    ok: boolean;
    message: string | null;
}

export interface PlatformDiscussion {
    number: number;
    title: string;
    url: string;
    category: string;
    comments: number;
    answered: boolean;
    updatedAt: string;
}

/** Optional operational surfaces beyond issues/PRs (GitHub Actions, deployments, releases, security alerts, discussions). */
export interface PlatformOperations {
    /** Repository discussions, newest activity first. */
    listDiscussions?(ctx: PluginContext, repositoryFullName: string, limit?: number): Promise<PlatformDiscussion[]>;
    /** Reply in a discussion as the bot. */
    replyToDiscussion?(ctx: PluginContext, repositoryFullName: string, discussionNumber: number, body: string): Promise<void>;
    /** Categories a new discussion can be filed under. */
    discussionCategories?(ctx: PluginContext, repositoryFullName: string): Promise<Array<{ id: string; name: string }>>;
    /** Start a discussion as the bot. */
    createDiscussion?(ctx: PluginContext, repositoryFullName: string, input: { categoryId: string; title: string; body: string }): Promise<{ url: string }>;
    overview(ctx: PluginContext, repositoryFullName: string): Promise<PlatformOperationsOverview>;
    /** Re-run an Actions workflow run. */
    rerunWorkflow?(ctx: PluginContext, repositoryFullName: string, runId: number): Promise<void>;
    /** Re-run only the failed jobs of an Actions workflow run. */
    rerunFailedWorkflow?(ctx: PluginContext, repositoryFullName: string, runId: number): Promise<void>;
    /** Cancel an in-progress Actions workflow run. */
    cancelWorkflow?(ctx: PluginContext, repositoryFullName: string, runId: number): Promise<void>;
    /** Jobs and steps of one Actions workflow run, first page only. */
    runJobs?(ctx: PluginContext, repositoryFullName: string, runId: number): Promise<PlatformWorkflowJob[]>;
    /** Check runs on a ref (a branch, tag, commit SHA or `refs/pull/<n>/head`). */
    listCheckRuns?(ctx: PluginContext, repositoryFullName: string, ref: string): Promise<PlatformCheckRun[]>;
    /** Inline annotations of one check run (first page only), so a failure points at the file and line. */
    listCheckAnnotations?(ctx: PluginContext, repositoryFullName: string, checkRunId: number): Promise<PlatformCheckAnnotations>;
    /** The tail of the log of the job that failed in a workflow run, bounded so it can go into a prompt. */
    failedJobLogs?(
        ctx: PluginContext,
        repositoryFullName: string,
        runId: number,
        options?: { jobId?: number; maxChars?: number },
    ): Promise<PlatformFailedJobLogs>;
    /** Reviews of the most recently updated pull requests, newest pull request first. */
    listPullRequestReviews?(ctx: PluginContext, repositoryFullName: string, limit?: number): Promise<PlatformPullRequestReview[]>;
    /** Add or remove one label on an issue or pull request. Needs the host's issues-write permission. */
    setIssueLabel?(ctx: PluginContext, repositoryFullName: string, issueNumber: number, label: string, action: 'add' | 'remove'): Promise<void>;
    /**
     * The item's current revision (its `updatedAt`), who authored it and whether it is a pull request. Automatic work
     * (like issue auto-triage) reads this to deduplicate by revision instead of starting twice. Null when it is gone.
     */
    issueRevision?(ctx: PluginContext, repositoryFullName: string, number: number): Promise<{ updatedAt: string; author: string | null; isPullRequest: boolean } | null>;
    /** Read-only relationships of one issue or pull request: parent, sub-issues, cross-references and linked items. */
    relationshipGraph?(ctx: PluginContext, repositoryFullName: string, number: number): Promise<PlatformItemGraph>;
    /** Effective App permissions for the repositories the bot can see, with what each missing grant blocks. */
    repositoryPermissions?(ctx: PluginContext, repositoryFullName?: string | null): Promise<PlatformPermissionMatrix>;
    /** Merge a pull request. Throws with the host's own reason (conflicts, failing checks) when it refuses. */
    mergePullRequest?(ctx: PluginContext, repositoryFullName: string, number: number, input: { method: 'merge' | 'squash' | 'rebase'; title?: string | null; message?: string | null }): Promise<void>;
    /** Close or reopen an issue or pull request. */
    setItemState?(ctx: PluginContext, repositoryFullName: string, number: number, kind: TargetType, state: 'open' | 'closed'): Promise<void>;
    /** People who can be assigned to an issue or pull request. */
    listAssignableUsers?(ctx: PluginContext, repositoryFullName: string): Promise<PlatformAssignableUser[]>;
    /** Add or remove one assignee on an issue or pull request. */
    setItemAssignee?(ctx: PluginContext, repositoryFullName: string, number: number, login: string, action: 'add' | 'remove'): Promise<void>;
    /** Milestones of a repository, open and closed. */
    listMilestones?(ctx: PluginContext, repositoryFullName: string): Promise<PlatformMilestone[]>;
    /** Move an issue or pull request to a milestone, or clear it with `null`. */
    setItemMilestone?(ctx: PluginContext, repositoryFullName: string, number: number, kind: TargetType, milestone: number | null): Promise<void>;
    /** Dismiss one Dependabot alert. The reason is the platform's accepted vocabulary. */
    dismissDependabotAlert?(ctx: PluginContext, repositoryFullName: string, alertNumber: number, reason: string): Promise<void>;
    /** Dismiss one code-scanning alert with the platform's accepted reason. */
    dismissCodeScanningAlert?(ctx: PluginContext, repositoryFullName: string, alertNumber: number, reason: string): Promise<void>;
    /** Resolve one secret-scanning alert with the platform's accepted resolution. */
    resolveSecretScanningAlert?(ctx: PluginContext, repositoryFullName: string, alertNumber: number, resolution: string): Promise<void>;
    /** Open an issue with its labels, assignee and milestone in one call. `type` and `priority` are used where the platform has them (Jira). */
    createIssue?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: { title: string; body: string; labels?: string[]; assignee?: string; milestone?: number | null; type?: string; priority?: string },
    ): Promise<{ number: number; url: string }>;
    /** Issue templates of a repository (markdown templates and issue forms), so an issue can be opened from one. */
    listIssueTemplates?(ctx: PluginContext, repositoryFullName: string): Promise<PlatformIssueTemplate[]>;
    /** Open an issue from one of the repository's templates, with the form fields the author filled in. */
    createIssueFromTemplate?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: { templateId: string; title?: string | null; fields?: Record<string, string>; labels?: string[] },
    ): Promise<{ number: number; url: string }>;
    /** Whether a pull request is set to merge by itself, and with which method. */
    pullRequestAutoMerge?(ctx: PluginContext, repositoryFullName: string, number: number): Promise<PlatformAutoMergeState | null>;
    /** Turn auto-merge on (with a method) or off on a pull request, and report the resulting state. */
    setPullRequestAutoMerge?(
        ctx: PluginContext,
        repositoryFullName: string,
        number: number,
        input: { enabled: boolean; method?: 'merge' | 'squash' | 'rebase' },
    ): Promise<PlatformAutoMergeState>;
    /** Read-only summary of one branch's protection rule. */
    branchProtection?(ctx: PluginContext, repositoryFullName: string, branch: string): Promise<PlatformBranchProtection>;
    /** Approval rules and current approvals of one merge request (GitLab). */
    pullRequestApprovalRules?(ctx: PluginContext, repositoryFullName: string, number: number): Promise<PlatformApprovalSummary | null>;
    /** Open issues with their labels, assignees and age, for the triage panel. */
    listTriageItems?(ctx: PluginContext, repositoryFullName: string, limit?: number): Promise<PlatformTriageItem[]>;
    /** Apply a triage decision: a priority label, more labels and one assignee. Each action reports its own outcome. */
    applyIssueTriage?(
        ctx: PluginContext,
        repositoryFullName: string,
        number: number,
        input: { labels: string[]; assignee?: string | null; priorityLabel?: string | null },
    ): Promise<PlatformTriageResult[]>;
    /** Projects (v2) of the repository owner with their fields and options. `after` pages through boards; notes say what permission was missing. */
    listProjectFields?(ctx: PluginContext, repositoryFullName: string, options?: { after?: string | null }): Promise<{ projects: PlatformProjectBoard[]; notes: string[]; nextCursor: string | null }>;
    /** Move an issue or pull request to another option of a single-select field on a Projects (v2) board. */
    moveProjectItem?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: { number: number; kind: TargetType; projectId: string; fieldId: string; optionId: string },
    ): Promise<void>;
    /** Write any board field kind: single-select, text, number, date or iteration. */
    setProjectItemFieldValue?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: { number: number; kind: TargetType; projectId: string; fieldId: string; value: PlatformProjectFieldValue },
    ): Promise<void>;
    /** Write the same field on several items (hosts bound the batch). Every item reports its own outcome. */
    bulkSetProjectItemFieldValue?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: { items: Array<{ number: number; kind: TargetType }>; projectId: string; fieldId: string; value: PlatformProjectFieldValue },
    ): Promise<Array<{ number: number; ok: boolean; message: string | null }>>;
    /**
     * Put an item on a Projects (v2) board: link an existing issue or pull request, or create a draft issue on the board.
     * `fieldDefaults` are written right after the item exists; a refused value is reported in `notes`, never silently dropped.
     */
    addProjectItem?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: {
            projectId: string;
            number?: number | null;
            kind?: TargetType;
            title?: string | null;
            body?: string | null;
            fieldDefaults?: Array<{ fieldId: string; value: PlatformProjectFieldValue }>;
        },
    ): Promise<{ itemId: string; url: string | null; draft: boolean; notes: string[] }>;
    /** Inline review threads of a pull request, with their comments. */
    listReviewThreads?(ctx: PluginContext, repositoryFullName: string, number: number): Promise<PlatformReviewThread[]>;
    /** Reply in one review thread as the bot. */
    replyToReviewThread?(ctx: PluginContext, repositoryFullName: string, threadId: string, body: string): Promise<{ url: string | null }>;
    /** Resolve or unresolve one review thread. */
    setReviewThreadResolved?(ctx: PluginContext, repositoryFullName: string, threadId: string, resolved: boolean): Promise<void>;
    /** Open issues whose title/body overlap the given text, best match first. */
    findDuplicateIssues?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: { title: string; body?: string; number?: number; limit?: number },
    ): Promise<PlatformDuplicateIssue[]>;
    /** CODEOWNERS rules from a ref, applied to a pull request's changed files or to explicit paths. */
    suggestCodeOwners?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: { number?: number; ref?: string; paths?: string[] },
    ): Promise<PlatformCodeOwners>;
    /** Request reviewers on a pull request. */
    requestPullRequestReviewers?(ctx: PluginContext, repositoryFullName: string, number: number, logins: string[]): Promise<{ requested: string[]; message: string | null }>;
    /** Discussions that are unanswered or older than a threshold, oldest first. */
    listDiscussionTriage?(ctx: PluginContext, repositoryFullName: string, input?: { limit?: number; olderThanDays?: number }): Promise<PlatformDiscussionTriage[]>;
    /** A starting point for a reply, to be edited before it is posted. */
    draftDiscussionReply?(ctx: PluginContext, repositoryFullName: string, discussionNumber: number): Promise<{ draft: string }>;
    /** Re-parse one stored webhook delivery, without starting a job (deliveries stay deduplicated by id). */
    replayWebhookDelivery?(ctx: PluginContext, deliveryId: string): Promise<PlatformWebhookReplay>;
    /** Submit one review on a pull request (approve, request changes or comment). */
    submitPullRequestReview?(
        ctx: PluginContext,
        repositoryFullName: string,
        number: number,
        input: { event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'; body?: string },
    ): Promise<{ state: string | null; url: string | null }>;
    /** Withdraw an approval already given on a pull request. */
    revokePullRequestReview?(ctx: PluginContext, repositoryFullName: string, number: number): Promise<void>;
    /** Workflows that can be dispatched by hand, with their repository path. */
    listWorkflows?(ctx: PluginContext, repositoryFullName: string): Promise<PlatformWorkflow[]>;
    /** Releases of a repository, newest first, with draft and pre-release state. */
    listReleases?(ctx: PluginContext, repositoryFullName: string, limit?: number): Promise<PlatformRelease[]>;
    /** Publish a release (or a draft) on a tag. Needs the host's contents-write permission. */
    createRelease?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: { tag: string; name?: string | null; body?: string | null; draft: boolean; prerelease: boolean },
    ): Promise<PlatformRelease>;
    /** Deployments of a repository with the state of their latest status. */
    listDeployments?(ctx: PluginContext, repositoryFullName: string, limit?: number): Promise<PlatformDeployment[]>;
    /** Dispatch one workflow on a ref with its inputs. Returns the run the host created, when it says. */
    dispatchWorkflow?(
        ctx: PluginContext,
        repositoryFullName: string,
        input: { workflowId: string; ref: string; inputs?: Record<string, string> },
    ): Promise<{ runId: number | null; url: string | null }>;
    /** Move an issue to another repository of the same host. */
    transferIssue?(ctx: PluginContext, repositoryFullName: string, number: number, targetRepository: string): Promise<{ url: string | null }>;
    /** Close an item and leave one comment explaining why, in that order. */
    closeIssueWithComment?(ctx: PluginContext, repositoryFullName: string, number: number, kind: TargetType, body: string): Promise<void>;
    /** The statuses a ticket can move to right now, from its workflow. */
    listTransitions?(ctx: PluginContext, scope: string, number: number): Promise<PlatformTransition[]>;
    /** Apply one transition, optionally with a comment posted first. */
    transitionItem?(ctx: PluginContext, scope: string, number: number, input: { transitionId: string; comment?: string }): Promise<void>;
    /** Post one comment on a ticket as the bot. */
    addIssueComment?(ctx: PluginContext, scope: string, number: number, body: string): Promise<{ url: string | null }>;
}

/**
 * Read-only picture of how projects and platforms are linked: a node per platform, per work scope (a project or a
 * repository) and per reachable code repository, an edge per platform link. Warnings say which links point at a
 * platform or a repository that is missing, disabled or does not offer what the link promises.
 *
 * Pure and host-neutral: the dashboard builds the input from the data it already has, so this needs no new route.
 */
export type LinkGraphNodeKind = 'platform' | 'project' | 'repository';

export interface LinkGraphNode {
    /** Stable id: `platform:<id>`, `project:<platform>:<scope>`, `repository:<platform>:<fullName>`, `any`. */
    id: string;
    kind: LinkGraphNodeKind;
    label: string;
    platform: string | null;
    enabled: boolean;
}

export interface LinkGraphEdge {
    id: string;
    from: string;
    to: string;
    label: string;
    capabilities: string[];
    enabled: boolean;
}

export interface LinkGraphWarning {
    /** The link at fault, or null for a graph-wide warning. */
    linkId: string | null;
    level: 'broken' | 'warning';
    message: string;
}

export interface LinkGraphInput {
    platforms: ReadonlyArray<{ id: string; name: string; provides: readonly string[]; enabled: boolean }>;
    /** Work scopes the platforms expose (Jira projects, GitHub repositories). */
    projects?: ReadonlyArray<{ platform: string; scope: string; label?: string }>;
    /** Code repositories a code host exposes. */
    repositories?: ReadonlyArray<{ platform: string; fullName: string }>;
    links: ReadonlyArray<{
        id: string;
        name?: string;
        enabled: boolean;
        sourcePlugin: string | null;
        sourcePattern: string | null;
        targetPlugin: string;
        targetPattern: string;
        capabilities: readonly string[];
    }>;
}

export interface LinkGraph {
    nodes: LinkGraphNode[];
    edges: LinkGraphEdge[];
    warnings: LinkGraphWarning[];
}

/** Glob used by links: `*` matches anything (including `/`), `?` one character. */
export function linkGlob(pattern: string, value: string): boolean {
    if (pattern === '*' || pattern === '') return true;
    const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${source}$`, 'i').test(value);
}

const ANY_SOURCE = 'any';

/** Builds the link graph from data the dashboard already reads. Deterministic: same input, same output. */
export function buildLinkGraph(input: LinkGraphInput): LinkGraph {
    const nodes = new Map<string, LinkGraphNode>();
    const edges: LinkGraphEdge[] = [];
    const warnings: LinkGraphWarning[] = [];
    const platformOf = new Map(input.platforms.map((platform) => [platform.id, platform]));
    const provides = (id: string, capability: string) => Boolean(platformOf.get(id)?.provides.includes(capability));

    for (const platform of input.platforms) {
        nodes.set(`platform:${platform.id}`, { id: `platform:${platform.id}`, kind: 'platform', label: platform.name, platform: platform.id, enabled: platform.enabled });
    }
    for (const project of input.projects ?? []) {
        const id = `project:${project.platform}:${project.scope}`;
        nodes.set(id, { id, kind: 'project', label: project.label ?? project.scope, platform: project.platform, enabled: platformOf.get(project.platform)?.enabled ?? false });
    }
    for (const repository of input.repositories ?? []) {
        const id = `repository:${repository.platform}:${repository.fullName}`;
        nodes.set(id, { id, kind: 'repository', label: repository.fullName, platform: repository.platform, enabled: platformOf.get(repository.platform)?.enabled ?? false });
    }
    const hasProjects = new Set((input.projects ?? []).map((project) => project.platform));
    const hasRepositories = new Set((input.repositories ?? []).map((repository) => repository.platform));

    for (const link of input.links) {
        const name = link.name?.trim() || link.id;
        const target = platformOf.get(link.targetPlugin);
        const source = link.sourcePlugin ? platformOf.get(link.sourcePlugin) : null;
        const broken = (message: string) => warnings.push({ linkId: link.id, level: 'broken', message: `${name}: ${message}` });

        if (!target) broken(`the target platform “${link.targetPlugin}” is not installed`);
        if (link.sourcePlugin && !source) broken(`the source platform “${link.sourcePlugin}” is not installed`);
        if (target && link.capabilities.some((capability) => capability.startsWith('code-')) && !provides(link.targetPlugin, 'code-host')) {
            broken(`${target.name} does not host code, so it cannot serve ${link.capabilities.filter((capability) => capability.startsWith('code-')).join(', ')}`);
        }
        if (target && link.capabilities.some((capability) => !capability.startsWith('code-')) && !provides(link.targetPlugin, 'work-source') && !provides(link.targetPlugin, 'code-host')) {
            broken(`${target.name} is neither a source of work nor a code host`);
        }
        if (source && !provides(source.id, 'work-source')) broken(`${source.name} is not a source of work`);
        if (target && !target.enabled) warnings.push({ linkId: link.id, level: 'warning', message: `${name}: ${target.name} is turned off, so the link does nothing` });
        if (!link.enabled) warnings.push({ linkId: link.id, level: 'warning', message: `${name}: the link itself is turned off` });

        // A link that matches nothing known is probably a leftover: say so instead of drawing a dangling line.
        if (target && link.enabled) {
            const targets = new Set<string>();
            for (const project of input.projects ?? []) if (project.platform === link.targetPlugin && linkGlob(link.targetPattern, project.scope)) targets.add(`project:${project.platform}:${project.scope}`);
            for (const repository of input.repositories ?? []) if (repository.platform === link.targetPlugin && linkGlob(link.targetPattern, repository.fullName)) targets.add(`repository:${repository.platform}:${repository.fullName}`);
            const knownTargets = hasProjects.has(link.targetPlugin) || hasRepositories.has(link.targetPlugin);
            if (knownTargets && targets.size === 0) warnings.push({ linkId: link.id, level: 'warning', message: `${name}: the target pattern “${link.targetPattern}” matches no ${hasRepositories.has(link.targetPlugin) ? 'repository' : 'project'} the bot can see` });
        }
        if (source && hasProjects.has(source.id) && link.sourcePattern) {
            const matches = (input.projects ?? []).some((project) => project.platform === source.id && linkGlob(link.sourcePattern!, project.scope));
            if (!matches) warnings.push({ linkId: link.id, level: 'warning', message: `${name}: the source pattern “${link.sourcePattern}” matches no project the bot can see` });
        }

        if (!target) continue;
        const from = link.sourcePlugin ? `platform:${link.sourcePlugin}` : ANY_SOURCE;
        if (from === ANY_SOURCE) nodes.set(ANY_SOURCE, { id: ANY_SOURCE, kind: 'platform', label: 'Any source', platform: null, enabled: true });
        const targetNodes = [
            ...(input.projects ?? []).filter((project) => project.platform === link.targetPlugin && linkGlob(link.targetPattern, project.scope)).map((project) => `project:${project.platform}:${project.scope}`),
            ...(input.repositories ?? []).filter((repository) => repository.platform === link.targetPlugin && linkGlob(link.targetPattern, repository.fullName)).map((repository) => `repository:${repository.platform}:${repository.fullName}`),
        ];
        if (!targetNodes.length) targetNodes.push(`platform:${link.targetPlugin}`);
        for (const to of targetNodes) {
            edges.push({ id: `link:${link.id}->${to}`, from, to, label: name, capabilities: [...link.capabilities], enabled: link.enabled && target.enabled });
        }
    }
    return { nodes: [...nodes.values()], edges, warnings };
}

export interface PlatformPlugin {
    readonly manifest: PluginManifest;

    /** Optional: values for a setting with dynamic options (a project, an organisation). Must not throw for ordinary problems: return `error`. */
    fieldOptions?(ctx: PluginContext, key: string, query?: string): Promise<FieldOptionsResult>;

    /** Called after the platform boots and whenever the plugin's configuration changes. */
    init?(ctx: PluginContext): Promise<void>;

    // ---- the bot and onboarding
    /** Cheap: the bot's identity (or null before it exists). Called on every webhook. */
    getBot(ctx: PluginContext): Promise<BotIdentity | null>;
    status(ctx: PluginContext): Promise<HostStatus>;
    /** Re-read installations, repositories and projects. Normally driven by webhooks, not by a button. */
    sync(ctx: PluginContext): Promise<SyncResult>;
    /** Optional: operational surfaces (Actions, deployments, releases, security alerts) for one repository. */
    operations?: PlatformOperations;
    /**
     * Optional: auth and permissions of the connected account, for the health dashboard. The core adds the last webhook
     * delivery and recent errors next to it; a platform that cannot tell returns what it knows and says so.
     */
    health?(ctx: PluginContext): Promise<PlatformHealthReport>;
    /**
     * Optional: the permission request wizard. Says what is missing for one repository/project (or the whole account)
     * and how to grant it on the platform, step by step.
     */
    permissionRequest?(ctx: PluginContext, scope?: string | null): Promise<PlatformPermissionRequest>;
    checkBotName?(ctx: PluginContext, name: string): Promise<NameCheck>;
    /** `features` are optional capabilities the operator opted into (GitHub: `projects`). */
    startRegistration?(ctx: PluginContext, input: { botName: string; owner?: string; features?: string[] }): Promise<RegistrationStart>;
    /** Optional: connect a bot that already exists instead of creating one. */
    connect?: ExistingBotConnector;
    /** Optional: replace the credentials of the connected bot (a lost private key). */
    rotate?: CredentialRotation;
    /**
     * Optional, additive: recognise a link to something on this platform (a ticket, pull request, commit, release, compare page...).
     * Return null for a link that is not yours. A review started from a link asks every enabled platform first, before the
     * core's generic recogniser of well-known hosts, so a plugin for a self-hosted or unusual host can own its own URLs.
     */
    resolveUrl?(ctx: PluginContext, url: string): Promise<ResolvedUrl | null>;
    /** Link (or clear) the real account whose assignment hands work to the bot. */
    setAssignee?(ctx: PluginContext, personId: number | null): Promise<BotIdentity>;

    // ---- HTTP the platform calls or redirects the browser to: `/plugins/<id>/<path>` and `/webhooks/<id>`
    handleHttp(ctx: PluginContext, request: PluginHttpRequest): Promise<PluginHttpResponse>;

    // ---- signing in to the dashboard with this platform
    signIn?: {
        authorizeUrl(ctx: PluginContext, input: { state: string; redirectUri: string }): Promise<string | null>;
        identityFromCode(ctx: PluginContext, input: { code: string; redirectUri: string }): Promise<HostIdentity>;
    };

    // ---- optional: let a real account speak as the bot (comments, mentions, assignments)
    speakingAccount?: {
        authorizeUrl(ctx: PluginContext, input: { state: string; redirectUri: string }): Promise<string | null>;
        connect(ctx: PluginContext, input: { code: string; redirectUri: string }): Promise<{ login: string; id: number }>;
        disconnect(ctx: PluginContext): Promise<void>;
    };

    // ---- facets: present exactly when the manifest's `provides` lists them
    workSource?: WorkSourceFacet;
    codeHost?: CodeHostFacet;
}
