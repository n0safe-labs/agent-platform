/**
 * Host-neutral vocabulary shared by code-host plugins and the core. The names follow GitHub's webhook model
 * because it is the richest common denominator; other hosts map their events onto it.
 */

export type TargetType = 'issue' | 'pull_request';

/** An event that may start work. The core's trigger policy decides what to do with it. */
export interface TriggerEvent {
    /** `issues` | `issue_comment` | `pull_request` | `pull_request_review_comment` | host-specific names. */
    event: string;
    /** `opened` | `created` | `labeled` | `assigned` | `edited` | ... */
    action: string;
    /** Login of whoever caused the event. */
    actor: string;
    label?: string;
    commentBody?: string;
    /** Issue or PR description (for tag detection on creation). */
    body?: string;
    targetType?: TargetType;
    /** The actor's relationship to the repository: OWNER | MEMBER | COLLABORATOR | CONTRIBUTOR | NONE. */
    authorAssociation?: string;
    /** Host id of the account an `assigned` event assigned the item to (a number on GitHub, an account id string on Jira). */
    assigneeId?: string | number;
}

export interface WorkRef {
    /**
     * Where the item lives on its platform: `owner/name` on GitHub, the project key (`PROJ`) on Jira. The platform
     * itself is not named here: the core knows it from the route the delivery arrived on.
     */
    scope: string;
    number: number;
    targetType: TargetType;
    title?: string;
    url?: string;
    /** Id of the comment that carried the trigger (for acknowledging it). */
    commentId?: number;
    /** Labels the item carries at event time (policies can require or block labels). */
    labels?: string[];
}

/** How a run of checks ended (GitHub's `conclusion`; other hosts map their pipeline results onto it). */
export type CiConclusion = 'success' | 'failure' | 'cancelled' | 'timed_out' | 'neutral' | 'skipped' | 'action_required' | 'stale' | 'startup_failure';

/** A set of checks (a check suite, a workflow run, a pipeline) finished on a branch. */
export interface CiCompletion {
    /** Where the code lives (`owner/name`). */
    repository: string;
    branch: string;
    headSha: string;
    conclusion: CiConclusion;
    /** Open pull requests the host associates with this run (may be empty). */
    prNumbers: number[];
    /** Where a person can read the run. */
    url: string | null;
    /** The host's event that carried it (`check_suite` | `workflow_run`). */
    source: string;
    /** The workflow's name, when the host says. */
    name?: string;
    /** The host's id for this run/suite (GitHub: `workflow_run.id` or `check_suite.id`). */
    runId?: number | null;
    /** Which attempt produced it (GitHub: `workflow_run.run_attempt`; 1 when the host does not say). */
    runAttempt?: number | null;
    /** The repository's default branch at event time, when the host names it. */
    defaultBranch?: string | null;
}

export type HostEvent =
    | { type: 'work'; deliveryId: string; work: WorkRef; trigger: TriggerEvent }
    /** Checks finished on a branch: the core may start a follow-up run when they failed on a pull request an agent opened. */
    | ({ type: 'ci_completed'; deliveryId: string } & CiCompletion)
    /** Installations/repositories/people changed: the core refreshes its view and tells the dashboard. */
    | { type: 'directory-changed'; deliveryId: string; reason: string }
    | { type: 'ignored'; deliveryId: string; reason: string };

export interface Person {
    id: number | string;
    login: string;
    avatarUrl: string | null;
}

export interface WorkItem {
    number: number;
    title: string;
    url: string;
    author: string | null;
    updatedAt: string;
    kind: TargetType;
    labels: string[];
    /** Description text (used for duplicate detection). */
    body?: string;
}

export interface ProjectRef {
    /** Opaque host id (a GitHub Projects v2 node id). */
    id: string;
    title: string;
    url: string;
    /** Owner login (organization or user). */
    owner: string;
}

export interface BotIdentity {
    name: string;
    slug: string;
    /** What people type to tag it (the primary handle). */
    handle: string;
    /** Every handle that reaches the bot (e.g. the App's and a speaking account's). */
    mentionHandles: string[];
    triggerLabel: string;
    triageLabel: string;
    /** The login the bot's own events carry. */
    botLogin: string;
    avatarUrl: string;
    ownerLogin: string | null;
    assignee: { login: string; id: number | string } | null;
    /** `app` = the host's native bot account; `account` = a connected real account speaking as the bot. */
    speaksAs: 'app' | 'account';
    /** Login that comments are posted under. */
    speakerLogin: string;
}

export interface NameCheck {
    ok: boolean;
    slug?: string;
    reason?: string;
    available?: boolean;
}

export interface HostInstallation {
    id: number;
    accountLogin: string;
    accountType: string | null;
    repositorySelection: string | null;
    suspended: boolean;
}

export interface HostRepository {
    fullName: string;
    private: boolean;
    defaultBranch: string | null;
    installationId: number;
}

/** A place work comes from on a platform: a repository or a project/board. */
export interface WorkScopeInfo {
    /** What goes in `WorkRef.scope`. */
    id: string;
    label: string;
    kind: 'repository' | 'project';
    private?: boolean;
    url?: string | null;
    /** For a repository: the branch pull requests are based on by default. */
    defaultBranch?: string | null;
}

export interface HostStatus {
    configured: boolean;
    bot: BotIdentity | null;
    installUrl: string | null;
    installed: boolean;
    appUrl: string | null;
    /** Where the App's own settings live (organization Apps use the org settings page), when the host has one. */
    appSettingsUrl?: string | null;
    /** Where the host should send people after they install the bot (the host's "setup URL"), when it has one. */
    setupUrl?: string | null;
    /** Things an operator should fix before the bot can work (unreachable webhook address, missing permissions...). */
    warnings?: string[];
    installations: HostInstallation[];
    repositories: HostRepository[];
    /** Work scopes the bot can take work from (a work-source platform). Empty when the platform is code-only. */
    scopes?: WorkScopeInfo[];
    /**
     * What the dashboard must say about registering the webhook, in this platform's own words (Jira needs a secret in
     * the address, GitHub signs deliveries...). Null when the platform has nothing to add.
     */
    webhookHint?: string | null;
    /** The App's effective permissions as the host reports them (GitHub: `issues: write`, ...). */
    appPermissions?: Record<string, string> | null;
    /** Events the App is subscribed to. */
    appEvents?: string[] | null;
    /** Optional capability packs requested when the App was created/connected. */
    features?: string[] | null;
}

export interface SyncResult {
    installations: number;
    repositories: number;
}

export interface HostIdentity {
    id: number;
    login: string;
    name?: string | null;
    avatarUrl?: string | null;
}

/** What the host does when asked to start registering the bot. The dashboard just carries it out. */
export interface RegistrationStart {
    /** A browser form POST (GitHub's manifest flow). */
    kind: 'form-post';
    action: string;
    fields: Record<string, string>;
    state: string;
}
