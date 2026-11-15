/**
 * Pure release-centre logic: release trains, stage gates, changelog, semver advice, canary simulation,
 * incident clustering, promotion evidence, dependency queue and runbooks.
 *
 * Everything here takes plain data (and a clock where needed) so it can be tested without a browser or an API.
 * Nothing in this file deploys anything: plans are drafts for people to read.
 */

export const RELEASE_STAGES = ['build', 'test', 'security', 'review', 'publish'] as const;
export type ReleaseStage = (typeof RELEASE_STAGES)[number];

export const STAGE_LABEL: Record<ReleaseStage, string> = {
    build: 'Build',
    test: 'Test',
    security: 'Security',
    review: 'Review',
    publish: 'Publish',
};

/** The subset of an agent job the release centre reads. `agentJobs.list` returns compatible rows. */
export interface ReleaseJob {
    id: string;
    state: string;
    role: string;
    trigger: string;
    repositoryFullName: string;
    sourceRef: string;
    issueNumber: number;
    issueTitle: string | null;
    issueUrl?: string | null;
    baseRef: string | null;
    branchName: string | null;
    pullRequestUrl: string | null;
    agentModel: string | null;
    failureKind: string | null;
    failureMessage: string | null;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    durationMs: number | null;
}

export interface ReleaseCommit {
    sha: string;
    message: string;
    author: string;
    date: string;
    url: string;
    repository: string;
}

const SEMVER_PATTERN = /(?:^|[^\d])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/;
/** A version-looking date in an unrelated branch must not become a release label. Require release context. */
const VERSION_CONTEXT = /(?:^|[^\w])v\d|\brelease[/\s:-]?v?\d|\bversion[/\s:-]?v?\d|\bhotfix[/\s:-]?v?\d/i;

export interface VersionRef {
    version: string | null;
    source: 'branch' | 'title' | 'base' | null;
}

/** A release label never comes from thin air: branch, then title, then base ref. */
export function versionFromJob(job: Pick<ReleaseJob, 'branchName' | 'issueTitle' | 'baseRef'>): VersionRef {
    const sources: Array<[VersionRef['source'], string | null]> = [
        ['branch', job.branchName],
        ['title', job.issueTitle],
        ['base', job.baseRef],
    ];
    for (const [source, text] of sources) {
        if (!text || !VERSION_CONTEXT.test(text)) continue;
        const match = SEMVER_PATTERN.exec(text);
        if (match) return { version: match[1], source };
    }
    return { version: null, source: null };
}

export type GateStatus = 'passed' | 'failed' | 'running' | 'pending';

export interface StageGate {
    stage: ReleaseStage;
    status: GateStatus;
    jobs: ReleaseJob[];
    passed: number;
    failed: number;
    running: number;
}

export interface ReleaseTrain {
    key: string;
    repository: string;
    /** Null for a repository's work that carries no version label. */
    version: string | null;
    versionSource: VersionRef['source'];
    label: string;
    jobs: ReleaseJob[];
    stages: StageGate[];
    latestAt: string;
    latestFinishedAt: string | null;
    readiness: {
        verdict: 'blocked' | 'ready-with-gaps' | 'ready';
        blockers: ReleaseStage[];
        missing: ReleaseStage[];
        passed: ReleaseStage[];
        failed: number;
        running: number;
        succeeded: number;
    };
}

const ACTIVE_STATES = new Set(['SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING', 'WAITING_FOR_INPUT', 'VALIDATING', 'PUBLISHING']);
const FAILED_STATES = new Set(['FAILED', 'TIMED_OUT']);

export function isFailed(state: string): boolean {
    return FAILED_STATES.has(state);
}

export function isRunning(state: string): boolean {
    return ACTIVE_STATES.has(state);
}

const securityText = /security|vulnerab|cve\b|audit|secret|dependenc/i;
const testText = /\btests?\b|coverage|e2e|regression|qa\b/i;
const reviewText = /\breview\b|pull request|pr\b/i;

/**
 * Which gates a job provides evidence for. A solved issue can build the change and publish a pull request;
 * a reviewer only covers review. Unknown work defaults to build so it is never silently dropped.
 */
export function stagesForJob(job: Pick<ReleaseJob, 'role' | 'trigger' | 'issueTitle' | 'sourceRef' | 'pullRequestUrl' | 'state'>): ReleaseStage[] {
    const text = `${job.issueTitle ?? ''} ${job.sourceRef}`;
    const stages = new Set<ReleaseStage>();
    if (job.role === 'code_reviewer') stages.add('review');
    else if (job.role === 'qa_tester') stages.add('test');
    else if (job.role === 'investigator') stages.add(securityText.test(text) ? 'security' : 'review');
    else stages.add('build');

    if (job.role !== 'code_reviewer' && securityText.test(text)) stages.add('security');
    if (testText.test(text)) stages.add('test');
    if (job.role === 'issue_solver' && reviewText.test(text)) stages.add('review');
    if (job.role === 'issue_solver' && (job.pullRequestUrl || job.state === 'PUBLISHING')) stages.add('publish');
    if (job.state === 'PUBLISHING') stages.add('publish');
    return RELEASE_STAGES.filter((stage) => stages.has(stage));
}

function gateFor(stage: ReleaseStage, jobs: ReleaseJob[]): StageGate {
    const evidence = jobs.filter((job) => stagesForJob(job).includes(stage));
    const passed = evidence.filter((job) => job.state === 'SUCCEEDED').length;
    const failed = evidence.filter((job) => isFailed(job.state)).length;
    const running = evidence.filter((job) => isRunning(job.state) || job.state === 'QUEUED').length;
    const status: GateStatus = failed > 0 ? 'failed' : running > 0 ? 'running' : passed > 0 ? 'passed' : 'pending';
    return { stage, status, jobs: evidence, passed, failed, running };
}

const timeOf = (job: ReleaseJob): string => job.finishedAt || job.startedAt || job.createdAt;

/** A train's key: the repository and either its version or an explicit "unversioned" bucket. */
export const trainKey = (repository: string, version: string | null): string => `${repository}\u0000${version ?? 'unversioned'}`;

/**
 * Recent work grouped by repository and version label. A train appears only when it has at least one succeeded
 * job; failed and running jobs in the same group are kept as gate evidence. A repository with no versioned work
 * gets one explicit "Unversioned" train instead of an invented version number.
 */
export function groupReleaseTrains(jobs: ReadonlyArray<ReleaseJob>, limit = 12): ReleaseTrain[] {
    const groups = new Map<string, ReleaseJob[]>();
    const versionByRepository = new Map<string, boolean>();
    for (const job of jobs) {
        const { version } = versionFromJob(job);
        if (version) versionByRepository.set(job.repositoryFullName, true);
    }
    for (const job of jobs) {
        const { version } = versionFromJob(job);
        // Unversioned work in a repository that has versioned work stays out of the versioned trains.
        if (!version && versionByRepository.get(job.repositoryFullName)) continue;
        const key = trainKey(job.repositoryFullName, version);
        groups.set(key, [...(groups.get(key) ?? []), job]);
    }

    const trains: ReleaseTrain[] = [];
    for (const [key, members] of groups) {
        if (!members.some((job) => job.state === 'SUCCEEDED')) continue;
        const version = versionFromJob(members[0]).version;
        const sorted = [...members].sort((a, b) => timeOf(b).localeCompare(timeOf(a)));
        const stages = RELEASE_STAGES.map((stage) => gateFor(stage, members));
        const blockers = stages.filter((stage) => stage.status === 'failed').map((stage) => stage.stage);
        const missing = stages.filter((stage) => stage.status === 'pending').map((stage) => stage.stage);
        const passed = stages.filter((stage) => stage.status === 'passed').map((stage) => stage.stage);
        const build = stages.find((stage) => stage.stage === 'build');
        const test = stages.find((stage) => stage.stage === 'test');
        const verdict: ReleaseTrain['readiness']['verdict'] =
            blockers.length > 0 ? 'blocked' : build?.status === 'passed' && test?.status === 'passed' && missing.length === 0 ? 'ready' : 'ready-with-gaps';
        const finished = members.flatMap((job) => (job.finishedAt ? [job.finishedAt] : []));
        trains.push({
            key,
            repository: members[0].repositoryFullName,
            version,
            versionSource: versionFromJob(members[0]).source,
            label: version ? `v${version}` : 'Unversioned',
            jobs: sorted,
            stages,
            latestAt: sorted[0] ? timeOf(sorted[0]) : '',
            latestFinishedAt: finished.sort((a, b) => b.localeCompare(a))[0] ?? null,
            readiness: {
                verdict,
                blockers,
                missing,
                passed,
                failed: members.filter((job) => isFailed(job.state)).length,
                running: members.filter((job) => isRunning(job.state) || job.state === 'QUEUED').length,
                succeeded: members.filter((job) => job.state === 'SUCCEEDED').length,
            },
        });
    }
    return trains.sort((a, b) => b.latestAt.localeCompare(a.latestAt)).slice(0, limit);
}

/* ------------------------------------------------------------------------------------------------ changelog */

export type ChangeKind = 'feat' | 'fix' | 'perf' | 'security' | 'refactor' | 'docs' | 'test' | 'chore' | 'other';

export const CHANGE_LABEL: Record<ChangeKind, string> = {
    feat: 'Features',
    fix: 'Fixes',
    perf: 'Performance',
    security: 'Security',
    refactor: 'Refactoring',
    docs: 'Documentation',
    test: 'Tests',
    chore: 'Maintenance',
    other: 'Other',
};

const KIND_BY_PREFIX: Record<string, ChangeKind> = {
    feat: 'feat',
    feature: 'feat',
    fix: 'fix',
    bugfix: 'fix',
    perf: 'perf',
    security: 'security',
    sec: 'security',
    refactor: 'refactor',
    docs: 'docs',
    doc: 'docs',
    test: 'test',
    tests: 'test',
    chore: 'chore',
    build: 'chore',
    ci: 'chore',
    deps: 'chore',
    revert: 'chore',
};

export interface ParsedCommit {
    kind: ChangeKind;
    scope: string | null;
    title: string;
    breaking: boolean;
}

/** Conventional commits; a plain message becomes "other" rather than being forced into a category. */
export function parseConventionalCommit(message: string): ParsedCommit {
    const [header = '', ...body] = message.split(/\r?\n/);
    const match = /^([a-zA-Z]+)(?:\(([^)]+)\))?(!)?:\s+(.+)$/.exec(header.trim());
    if (!match) {
        return { kind: 'other', scope: null, title: header.trim() || '(no message)', breaking: /BREAKING[ -]CHANGE/i.test(message) };
    }
    return {
        kind: KIND_BY_PREFIX[match[1].toLowerCase()] ?? 'other',
        scope: match[2]?.trim() || null,
        title: match[4].trim(),
        breaking: Boolean(match[3]) || /BREAKING[ -]CHANGE/i.test(body.join('\n')),
    };
}

function kindFromTitle(title: string): ChangeKind {
    const text = title.toLowerCase();
    if (/security|vulnerab|cve\b|secret/.test(text)) return 'security';
    if (/^fix|bug|repair|hotfix/.test(text)) return 'fix';
    if (/^add|implement|support|introduce|feature|allow/.test(text)) return 'feat';
    if (/performance|speed|optimi[sz]e/.test(text)) return 'perf';
    if (/^refactor|cleanup|restructure/.test(text)) return 'refactor';
    if (/^docs?|documentation|readme/.test(text)) return 'docs';
    if (/^tests?|coverage/.test(text)) return 'test';
    if (/^chore|maintenance|bump|upgrade/.test(text)) return 'chore';
    return 'other';
}

export interface ChangelogEntry {
    kind: ChangeKind;
    title: string;
    scope: string | null;
    breaking: boolean;
    repository: string;
    /** Issue, pull request or commit link. */
    url: string | null;
    /** `#12`, `abc1234`, or a branch/source ref. */
    ref: string | null;
    author: string | null;
    at: string;
    sources: Array<'job' | 'commit'>;
}

const normaliseTitle = (title: string): string =>
    title
        .toLowerCase()
        .replace(/^[a-z]+(?:\([^)]+\))?!?:\s+/, '')
        .replace(/^(?:fix|feat|feature|add|implement|support|introduce|update|upgrade|remove|delete|refactor|docs?|tests?|chore|bump)\s+/, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

function addEntry(map: Map<string, ChangelogEntry>, entry: ChangelogEntry): void {
    const key = normaliseTitle(entry.title);
    if (!key) return;
    const existing = map.get(key);
    if (!existing) {
        map.set(key, entry);
        return;
    }
    if (!existing.sources.includes(entry.sources[0])) existing.sources.push(entry.sources[0]);
    if (entry.breaking) existing.breaking = true;
    if (!existing.url && entry.url) existing.url = entry.url;
    if (existing.kind === 'other' && entry.kind !== 'other') existing.kind = entry.kind;
}

export interface ChangelogInput {
    version: string | null;
    repository: string;
    jobs: ReadonlyArray<ReleaseJob>;
    commits: ReadonlyArray<ReleaseCommit>;
    generatedAt?: string;
}

export interface Changelog {
    entries: ChangelogEntry[];
    sections: Array<{ kind: ChangeKind; label: string; entries: ChangelogEntry[] }>;
    breaking: ChangelogEntry[];
    markdown: string;
    counts: Record<ChangeKind, number>;
    commitCount: number;
    jobCount: number;
}

const dateOf = (iso: string): string => (iso ? new Date(iso).toISOString().slice(0, 10) : '');

function entryLine(entry: ChangelogEntry): string {
    const scope = entry.scope ? `**${entry.scope}:** ` : '';
    const ref = entry.ref ? ` (${entry.url ? `[${entry.ref}](${entry.url})` : entry.ref})` : entry.url ? ` ([link](${entry.url}))` : '';
    return `- ${scope}${entry.title}${ref}`;
}

/** A changelog from succeeded job summaries and recent commits, deduplicated by normalised title. */
export function buildChangelog(input: ChangelogInput): Changelog {
    const map = new Map<string, ChangelogEntry>();
    const jobs = input.jobs.filter((job) => job.state === 'SUCCEEDED' && job.role !== 'code_reviewer');
    for (const job of jobs) {
        const title = (job.issueTitle ?? job.sourceRef ?? '').trim();
        if (!title) continue;
        addEntry(map, {
            kind: kindFromTitle(title),
            title,
            scope: null,
            breaking: /breaking/i.test(title),
            repository: job.repositoryFullName,
            url: job.issueUrl ?? job.pullRequestUrl ?? null,
            ref: job.sourceRef || `#${job.issueNumber}`,
            author: null,
            at: job.finishedAt || job.createdAt,
            sources: ['job'],
        });
    }
    for (const commit of input.commits) {
        const parsed = parseConventionalCommit(commit.message);
        const firstLine = commit.message.split(/\r?\n/)[0]?.trim() || parsed.title;
        addEntry(map, {
            kind: parsed.kind,
            title: parsed.title || firstLine,
            scope: parsed.scope,
            breaking: parsed.breaking,
            repository: commit.repository,
            url: commit.url || null,
            ref: commit.sha.slice(0, 7),
            author: commit.author || null,
            at: commit.date,
            sources: ['commit'],
        });
    }
    const entries = [...map.values()].sort((a, b) => b.at.localeCompare(a.at));
    const breaking = entries.filter((entry) => entry.breaking);
    const sections = RELEASE_STAGE_KINDS.map((kind) => ({
        kind,
        label: CHANGE_LABEL[kind],
        entries: entries.filter((entry) => !entry.breaking && entry.kind === kind),
    })).filter((section) => section.entries.length > 0);
    const counts = Object.fromEntries(RELEASE_STAGE_KINDS.map((kind) => [kind, entries.filter((entry) => entry.kind === kind).length])) as Record<ChangeKind, number>;
    const heading = input.version ? `v${input.version.replace(/^v/i, '')}` : 'Unreleased';
    const lines = [`# ${heading}`, '', `_${input.repository}${input.generatedAt ? ` · ${dateOf(input.generatedAt)}` : ''}_`, ''];
    if (breaking.length) lines.push('## Breaking changes', ...breaking.map(entryLine), '');
    for (const section of sections) lines.push(`## ${section.label}`, ...section.entries.map(entryLine), '');
    if (!entries.length) lines.push('No changes recorded in the loaded jobs and commits.', '');
    return { entries, sections, breaking, markdown: lines.join('\n'), counts, commitCount: input.commits.length, jobCount: jobs.length };
}

/** The sections in the order a reviewer expects: breaking first, then features down to maintenance. */
const RELEASE_STAGE_KINDS: ChangeKind[] = ['feat', 'fix', 'perf', 'security', 'refactor', 'docs', 'test', 'chore', 'other'];

/* --------------------------------------------------------------------------------------------------- semver */

export type BumpType = 'none' | 'patch' | 'minor' | 'major';

export interface SemverAdvice {
    valid: boolean;
    current: string;
    bump: BumpType;
    recommended: string;
    reasons: string[];
    error?: string;
}

export interface SemverChange {
    kind: ChangeKind;
    breaking?: boolean;
}

const parseSemver = (value: string): { major: number; minor: number; patch: number; prefix: string; prerelease: string | null } | null => {
    const match = /^(v)?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(value.trim());
    if (!match) return null;
    return { major: Number(match[2]), minor: Number(match[3]), patch: Number(match[4]), prefix: match[1] ?? '', prerelease: /-([0-9A-Za-z.-]+)$/.exec(value.trim())?.[1] ?? null };
};

export function bumpVersion(version: string, bump: BumpType): string | null {
    const parsed = parseSemver(version);
    if (!parsed) return null;
    if (bump === 'none') return version.trim();
    const { major, minor, patch, prefix } = parsed;
    if (bump === 'major') return `${prefix}${major + 1}.0.0`;
    if (bump === 'minor') return `${prefix}${major}.${minor + 1}.0`;
    return `${prefix}${major}.${minor}.${patch + 1}`;
}

/**
 * Semver 2.0 recommendation. Under 0.x a breaking change advances the minor version: 0.x makes no stability
 * promise, so a major bump would suggest a compatibility guarantee the project has not made.
 */
export function adviseSemver(input: { current: string; changes: ReadonlyArray<SemverChange> }): SemverAdvice {
    const parsed = parseSemver(input.current);
    if (!parsed) return { valid: false, current: input.current, bump: 'none', recommended: input.current, reasons: [], error: 'Use a semantic version such as 1.4.0 or v1.4.0.' };
    const breaking = input.changes.filter((change) => change.breaking);
    const features = input.changes.filter((change) => change.kind === 'feat');
    const fixes = input.changes.filter((change) => ['fix', 'perf', 'security'].includes(change.kind));
    const preStable = parsed.major === 0;
    let bump: BumpType = 'none';
    const reasons: string[] = [];
    if (breaking.length) {
        bump = preStable ? 'minor' : 'major';
        reasons.push(`${breaking.length} breaking change${breaking.length === 1 ? '' : 's'}${preStable ? ' under 0.x bump the minor version' : ''}.`);
    } else if (features.length) {
        bump = preStable ? 'patch' : 'minor';
        reasons.push(`${features.length} feature${features.length === 1 ? '' : 's'} add backward-compatible behaviour${preStable ? ' under 0.x' : ''}.`);
    } else if (fixes.length) {
        bump = 'patch';
        reasons.push(`${fixes.length} backward-compatible fix${fixes.length === 1 ? '' : 'es'}.`);
    } else if (input.changes.length) {
        bump = 'patch';
        reasons.push('Only maintenance, documentation or test changes: a patch keeps the number moving without promising anything new.');
    } else {
        reasons.push('No changes were recorded, so there is nothing to release.');
    }
    return { valid: true, current: input.current.trim(), bump, recommended: bumpVersion(input.current, bump) ?? input.current, reasons };
}

/* -------------------------------------------------------------------------------------------------- rollout */

export type RiskLevel = 'low' | 'medium' | 'high';

export interface RolloutSignals {
    failingJobs: number;
    timedOutJobs: number;
    securityEntries: number;
    breakingChanges: number;
    changedRepositories?: number;
    hasMigrations?: boolean;
}

export interface RiskAssessment {
    level: RiskLevel;
    score: number;
    reasons: string[];
}

export function assessRolloutRisk(signals: RolloutSignals): RiskAssessment {
    const reasons: string[] = [];
    let score = 0;
    if (signals.failingJobs) {
        score += Math.min(6, signals.failingJobs * 2);
        reasons.push(`${signals.failingJobs} failed job${signals.failingJobs === 1 ? '' : 's'} in the recent window.`);
    }
    if (signals.timedOutJobs) {
        score += Math.min(4, signals.timedOutJobs);
        reasons.push(`${signals.timedOutJobs} timed-out job${signals.timedOutJobs === 1 ? '' : 's'}.`);
    }
    if (signals.securityEntries) {
        score += Math.min(6, signals.securityEntries * 3);
        reasons.push(`${signals.securityEntries} security change${signals.securityEntries === 1 ? '' : 's'} need a closer look.`);
    }
    if (signals.breakingChanges) {
        score += Math.min(5, signals.breakingChanges * 2);
        reasons.push(`${signals.breakingChanges} breaking change${signals.breakingChanges === 1 ? '' : 's'}.`);
    }
    if (signals.hasMigrations) {
        score += 4;
        reasons.push('The release includes a database migration.');
    }
    if ((signals.changedRepositories ?? 0) > 1) {
        score += 2;
        reasons.push(`More than one repository is involved (${signals.changedRepositories}).`);
    }
    if (!reasons.length) reasons.push('No failing, timed-out or breaking evidence in the loaded window.');
    return { level: score >= 8 ? 'high' : score >= 3 ? 'medium' : 'low', score, reasons };
}

export interface RolloutStep {
    percent: number;
    audience: string;
    soakMinutes: number;
    /** How many people an audience of `users` would reach. */
    exposedUsers: number;
}

export interface RolloutPlan {
    version: string;
    risk: RiskAssessment;
    steps: RolloutStep[];
    users: number;
    haltCriteria: string[];
    rollbackTriggers: string[];
    approvalRequired: boolean;
    note: string;
}

const CANARY_STEPS: Record<RiskLevel, { percents: number[]; soaks: number[] }> = {
    low: { percents: [5, 25, 50, 100], soaks: [10, 15, 30, 60] },
    medium: { percents: [1, 5, 10, 25, 50, 100], soaks: [15, 20, 30, 45, 60, 90] },
    high: { percents: [1, 2, 5, 10, 25, 50, 100], soaks: [20, 30, 45, 60, 90, 120, 180] },
};

const HALT: Record<RiskLevel, string[]> = {
    low: ['Canary health checks fail twice in a row.', 'Error rate is more than 2× the baseline for 10 minutes.', 'p95 latency is more than 1.5× the baseline.'],
    medium: ['Canary health checks fail once.', 'Error rate is more than 1.5× the baseline for 5 minutes.', 'p95 latency is more than 1.3× the baseline.', 'A critical flow fails in the canary audience.'],
    high: ['Any canary health check fails.', 'Error rate rises above the baseline at all for 5 minutes.', 'p95 latency is more than 1.2× the baseline.', 'A security, data-loss or payment flow reports one failure.', 'The on-call owner cannot be reached.'],
};

/** A plan only: percentages, soak times and stop conditions. It never changes traffic by itself. */
export function simulateRollout(input: { version: string; signals: RolloutSignals; users?: number }): RolloutPlan {
    const risk = assessRolloutRisk(input.signals);
    const users = Math.max(0, Math.round(input.users ?? 1000));
    const shape = CANARY_STEPS[risk.level];
    const steps = shape.percents.map((percent, index) => ({
        percent,
        audience: percent === 100 ? 'Everyone' : `Canary ${percent}%`,
        soakMinutes: shape.soaks[index] ?? shape.soaks[shape.soaks.length - 1],
        exposedUsers: Math.round((users * percent) / 100),
    }));
    return {
        version: input.version,
        risk,
        steps,
        users,
        haltCriteria: HALT[risk.level],
        rollbackTriggers: [
            'A halt criterion is met and the owner confirms the bad signal.',
            'The previous version is not healthy either: stop and investigate before reverting.',
            'Data written by the new version cannot be read by the old one.',
        ],
        approvalRequired: risk.level !== 'low',
        note: 'Simulation only. This page does not deploy, promote or change traffic.',
    };
}

/* ------------------------------------------------------------------------------------------------- rollback */

export interface ChecklistItem {
    id: string;
    label: string;
}

export interface ChecklistGroup {
    id: string;
    title: string;
    items: ChecklistItem[];
}

export function rollbackChecklist(input: { environment: 'dev' | 'staging' | 'production'; hasMigrations?: boolean; featureFlags?: boolean; canary?: boolean }): ChecklistGroup[] {
    const production = input.environment === 'production';
    const groups: ChecklistGroup[] = [
        {
            id: 'decide',
            title: 'Decide and announce',
            items: [
                { id: 'owner', label: 'Name the rollback owner and a second pair of eyes.' },
                { id: 'signal', label: 'Record the signal that triggered the rollback (error rate, latency, failing flow).' },
                { id: 'freeze', label: 'Freeze further promotions until the rollback is verified.' },
                { id: 'announce', label: production ? 'Tell the incident channel and support that production is rolling back.' : 'Tell the team channel that the environment is rolling back.' },
            ],
        },
        {
            id: 'revert',
            title: 'Revert',
            items: [
                { id: 'artifact', label: 'Point traffic back to the last known-good build; do not rebuild it under pressure.' },
                ...(input.canary ? [{ id: 'traffic', label: 'Return the canary audience to the stable version first, then the rest.' }] : []),
                ...(input.featureFlags ? [{ id: 'flags', label: 'Turn off the new feature flags; confirm the flags read as off in the running app.' }] : []),
                { id: 'cache', label: 'Clear or warm caches that may hold data shaped by the new version.' },
            ],
        },
        ...(input.hasMigrations
            ? [{
                  id: 'data',
                  title: 'Data (migration included)',
                  items: [
                      { id: 'backup', label: 'Confirm the pre-release backup or snapshot exists and is readable.' },
                      { id: 'compat', label: 'Check the old version can read data written by the new one before reverting.' },
                      { id: 'restore', label: 'Restore or run the down migration only with the owner and a second approver.' },
                      { id: 'verify-data', label: 'Verify row counts and a sample of critical records after the restore.' },
                  ],
              }]
            : []),
        {
            id: 'verify',
            title: 'Verify and close',
            items: [
                { id: 'health', label: 'Health checks, error rate and p95 latency are back at the agreed baseline.' },
                { id: 'flow', label: 'Exercise the critical user flow end to end.' },
                { id: 'monitor', label: 'Watch for at least one full soak window before closing.' },
                { id: 'postmortem', label: 'Open a postmortem draft and link the release and incident timeline.' },
                { id: 'unfreeze', label: 'Unfreeze promotions only after the owner signs off.' },
            ],
        },
    ];
    return groups;
}

/* -------------------------------------------------------------------------------------------------- incidents */

export type IncidentSeverity = 'low' | 'medium' | 'high';

export interface IncidentCluster {
    key: string;
    failureKind: string;
    repository: string;
    model: string;
    count: number;
    firstAt: string;
    lastAt: string;
    severity: IncidentSeverity;
    jobs: ReleaseJob[];
    timeline: Array<{ at: string; label: string; state: string; jobId: string; ref: string }>;
    probableCause: string | null;
}

const refOf = (job: ReleaseJob): string => job.sourceRef || `${job.repositoryFullName}#${job.issueNumber}`;
const atOf = (job: ReleaseJob): string => job.finishedAt || job.startedAt || job.createdAt;

/** Failed and timed-out jobs grouped by cause, repository and model, worst first. */
export function clusterIncidents(jobs: ReadonlyArray<ReleaseJob>, limit = 8): IncidentCluster[] {
    const map = new Map<string, IncidentCluster>();
    for (const job of jobs) {
        if (!isFailed(job.state) && !job.failureKind) continue;
        const failureKind = job.failureKind || 'unknown';
        const model = job.agentModel || 'unknown';
        const key = `${failureKind}\u0000${job.repositoryFullName}\u0000${model}`;
        const at = atOf(job);
        const existing = map.get(key);
        if (!existing) {
            map.set(key, {
                key,
                failureKind,
                repository: job.repositoryFullName,
                model,
                count: 1,
                firstAt: at,
                lastAt: at,
                severity: 'low',
                jobs: [job],
                timeline: [{ at, label: `${failureKind} · ${job.state.toLowerCase().replace('_', ' ')}`, state: job.state, jobId: job.id, ref: refOf(job) }],
                probableCause: job.failureMessage || null,
            });
            continue;
        }
        existing.count += 1;
        if (at < existing.firstAt) existing.firstAt = at;
        if (at > existing.lastAt) existing.lastAt = at;
        existing.jobs.push(job);
        existing.timeline.push({ at, label: `${failureKind} · ${job.state.toLowerCase().replace('_', ' ')}`, state: job.state, jobId: job.id, ref: refOf(job) });
        if (!existing.probableCause && job.failureMessage) existing.probableCause = job.failureMessage;
    }
    for (const cluster of map.values()) {
        cluster.jobs.sort((a, b) => atOf(a).localeCompare(atOf(b)));
        cluster.timeline.sort((a, b) => a.at.localeCompare(b.at));
        cluster.severity = cluster.count >= 5 ? 'high' : cluster.count >= 2 ? 'medium' : 'low';
    }
    return [...map.values()].sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt)).slice(0, limit);
}

export function postmortemDraft(cluster: IncidentCluster, generatedAt = new Date().toISOString()): string {
    const cause = cluster.probableCause ? `The first recorded message was: ${cluster.probableCause}` : 'No failure message was recorded; start from the job events.';
    const lines = [
        `# Incident draft · ${cluster.failureKind} on ${cluster.repository}`,
        '',
        `_Draft generated ${dateOf(generatedAt)}. Not published. Fill in what is missing and remove what is wrong._`,
        '',
        '## Summary',
        `A cluster of ${cluster.count} ${cluster.count === 1 ? 'job' : 'jobs'} failed with “${cluster.failureKind}” in ${cluster.repository} using ${cluster.model}.`,
        '',
        '## Impact',
        `- Repository: ${cluster.repository}`,
        `- Affected jobs: ${cluster.count}`,
        `- Window: ${cluster.firstAt} to ${cluster.lastAt}`,
        '- User or release impact: TODO',
        '',
        '## Detection',
        'The cluster was assembled from recent failed and timed-out jobs in the release centre. TODO: how would we notice sooner?',
        '',
        '## Timeline',
        ...cluster.timeline.map((event) => `- ${event.at} · ${event.ref} · ${event.label}`),
        '',
        '## Probable cause',
        cause,
        '',
        '## Contributing factors',
        '- TODO: what made this more likely?',
        '',
        '## What went well',
        '- TODO',
        '',
        '## Action items',
        '- [ ] Owner: reproduce with the same model and repository.',
        '- [ ] Owner: add a guard or check that would have stopped this earlier.',
        '- [ ] Owner: link the fix and the release train that carries it.',
        '- [ ] Owner: share the finding with the people on call.',
        '',
    ];
    return lines.join('\n');
}

/* ------------------------------------------------------------------------------------------------- promotion */

export type PromotionEnvironment = 'dev' | 'staging' | 'production';

export interface PromotionColumn {
    environment: PromotionEnvironment;
    title: string;
    status: 'ready' | 'waiting' | 'blocked' | 'not-connected';
    evidence: string;
    approvals: Array<{ role: string; label: string }>;
}

/**
 * The promotion board uses the train's own gate evidence. It never says a deployment happened: approval rows are
 * placeholders until a backend promotion workflow exists.
 */
export function promotionBoard(train: ReleaseTrain | null): PromotionColumn[] {
    const build = train?.stages.find((stage) => stage.stage === 'build');
    const test = train?.stages.find((stage) => stage.stage === 'test');
    const security = train?.stages.find((stage) => stage.stage === 'security');
    const blocked = train?.readiness.verdict === 'blocked';
    const buildOk = build?.status === 'passed';
    const testOk = test?.status === 'passed';
    return [
        {
            environment: 'dev',
            title: 'Dev',
            status: blocked ? 'blocked' : buildOk ? 'ready' : 'waiting',
            evidence: train ? `${buildOk ? 'Build gate passed' : 'Build gate is not green'} · ${train.readiness.succeeded} succeeded job${train.readiness.succeeded === 1 ? '' : 's'}` : 'Choose a release train to see its evidence.',
            approvals: [],
        },
        {
            environment: 'staging',
            title: 'Staging',
            status: blocked ? 'blocked' : buildOk && testOk ? 'ready' : 'waiting',
            evidence: train ? `${testOk ? 'Test gate passed' : 'Test gate has no passing evidence'} · ${security?.status === 'pending' ? 'security gate has no evidence' : security?.status === 'failed' ? 'security gate failed' : 'security gate passed'}` : 'No train selected.',
            approvals: [
                { role: 'release-owner', label: 'Release owner sign-off' },
                { role: 'qa', label: 'QA sign-off' },
            ],
        },
        {
            environment: 'production',
            title: 'Production',
            status: 'not-connected',
            evidence: 'Promotion is not connected to a deployment system. Nothing will be deployed from this page.',
            approvals: [
                { role: 'release-owner', label: 'Release owner approval' },
                { role: 'security', label: 'Security approval (when the security gate is not green)' },
                { role: 'on-call', label: 'On-call acknowledgement' },
            ],
        },
    ];
}

/* ------------------------------------------------------------------------------------------------ dependencies */

export interface DependencyUpgrade {
    packageName: string;
    from: string;
    to: string;
    bump: BumpType;
    repository: string;
    url: string | null;
    sha: string;
}

const BUMP_PATTERN = /\b(?:bump|update|upgrade)\s+([@a-zA-Z0-9][\w@/.-]*)\s+from\s+v?([\w.+-]+)\s+to\s+v?([\w.+-]+)/i;

/** Bump commits are evidence, not a complete dependency inventory. No evidence means "unavailable". */
export function dependencyUpgradesFromCommits(commits: ReadonlyArray<ReleaseCommit>): DependencyUpgrade[] {
    const upgrades: DependencyUpgrade[] = [];
    for (const commit of commits) {
        const match = BUMP_PATTERN.exec(commit.message);
        if (!match) continue;
        const from = match[2];
        const to = match[3];
        upgrades.push({
            packageName: match[1],
            from,
            to,
            bump: targetBump(from, to),
            repository: commit.repository,
            url: commit.url || null,
            sha: commit.sha.slice(0, 7),
        });
    }
    return upgrades;
}

function targetBump(from: string, to: string): BumpType {
    const a = parseSemver(from);
    const b = parseSemver(to);
    if (!a || !b) return 'none';
    if (b.major !== a.major) return 'major';
    if (b.minor !== a.minor) return 'minor';
    if (b.patch !== a.patch) return 'patch';
    return 'none';
}

export const DEPENDENCY_QUEUE_UNAVAILABLE =
    'No dependency inventory is available through the API. The queue only lists package updates found in recent commit messages (“bump x from a to b”); it is not a full outdated/vulnerable dependency report.';

/* --------------------------------------------------------------------------------------------------- runbook */

export function releaseRunbook(train: ReleaseTrain | null, plan: RolloutPlan): ChecklistGroup[] {
    const version = train?.label ?? 'the release';
    return [
        {
            id: 'preflight',
            title: 'Pre-flight',
            items: [
                { id: 'window', label: `Agree the release window for ${version} and tell support.` },
                { id: 'owner', label: 'Name the release owner, the rollback owner and the on-call person.' },
                { id: 'gates', label: train ? `Review gates: ${train.stages.map((stage) => `${STAGE_LABEL[stage.stage]} ${stage.status}`).join(', ')}.` : 'Choose a release train and review its gates.' },
                { id: 'backup', label: 'Confirm the backup or snapshot needed by this release exists.' },
                { id: 'dashboards', label: 'Open the error-rate, latency and saturation dashboards before changing traffic.' },
                { id: 'flags', label: 'List the feature flags this release depends on and their intended state.' },
            ],
        },
        {
            id: 'rollout',
            title: 'Rollout',
            items: plan.steps.map((step) => ({ id: `canary-${step.percent}`, label: `Reach ${step.percent}% (${step.audience}), then soak ${step.soakMinutes} minutes. Halt on any stop condition.` })),
        },
        {
            id: 'verify',
            title: 'Verify',
            items: [
                { id: 'health', label: 'Health checks are green for every instance.' },
                { id: 'errors', label: 'Error rate is at or below the pre-release baseline.' },
                { id: 'latency', label: 'p95 latency is within the agreed budget.' },
                { id: 'flow', label: 'Exercise the critical user flow end to end.' },
                { id: 'data', label: 'Spot-check that new data is readable by the current version.' },
            ],
        },
        {
            id: 'close',
            title: 'Close',
            items: [
                { id: 'announce', label: `Announce ${version} as fully rolled out.` },
                { id: 'watch', label: 'Keep the release owner watching for one full soak window.' },
                { id: 'archive', label: 'Archive the changelog, plan and incident links with the release.' },
                { id: 'retro', label: 'Note anything that should change in the next runbook.' },
            ],
        },
    ];
}

export function checklistMarkdown(title: string, groups: ReadonlyArray<ChecklistGroup>, checked: Record<string, boolean>, generatedAt = new Date().toISOString()): string {
    const lines = [`# ${title}`, '', `_Generated ${dateOf(generatedAt)}. Draft checklist, not a deployment record._`, ''];
    for (const group of groups) {
        lines.push(`## ${group.title}`);
        for (const item of group.items) lines.push(`- [${checked[item.id] ? 'x' : ' '}] ${item.label}`);
        lines.push('');
    }
    return lines.join('\n');
}

/* ---------------------------------------------------------------------------------------------------- drafts */

export interface ReleaseDraft {
    version: string;
    notes: string;
    updatedAt: string;
}

export const RELEASE_DRAFTS_KEY = 'agent-platform.releases.drafts.v1';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

/** Local drafts only: nothing here is sent to the API. Bad or foreign JSON falls back to an empty draft set. */
export function readReleaseDrafts(storage: StorageLike | null | undefined): Record<string, ReleaseDraft> {
    if (!storage) return {};
    try {
        const raw = storage.getItem(RELEASE_DRAFTS_KEY);
        if (!raw) return {};
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return {};
        const result: Record<string, ReleaseDraft> = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (!value || typeof value !== 'object') continue;
            const draft = value as Record<string, unknown>;
            if (typeof draft.notes !== 'string' || typeof draft.version !== 'string') continue;
            result[key] = { notes: draft.notes, version: draft.version, updatedAt: typeof draft.updatedAt === 'string' ? draft.updatedAt : '' };
        }
        return result;
    } catch {
        return {};
    }
}

export function writeReleaseDrafts(storage: StorageLike | null | undefined, drafts: Record<string, ReleaseDraft>): boolean {
    if (!storage) return false;
    try {
        storage.setItem(RELEASE_DRAFTS_KEY, JSON.stringify(drafts));
        return true;
    } catch {
        return false;
    }
}

export function updateDraft(drafts: Record<string, ReleaseDraft>, key: string, patch: Partial<Pick<ReleaseDraft, 'version' | 'notes'>>, now = new Date().toISOString()): Record<string, ReleaseDraft> {
    const current = drafts[key] ?? { version: '', notes: '', updatedAt: '' };
    return { ...drafts, [key]: { ...current, ...patch, updatedAt: now } };
}
