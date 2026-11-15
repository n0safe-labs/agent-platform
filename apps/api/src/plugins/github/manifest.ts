/**
 * GitHub App Manifest flow (pure part).
 *
 * The dashboard submits this manifest to GitHub, the user confirms, and GitHub
 * redirects back with a temporary code that is exchanged for the app's
 * credentials. No private key is typed in by hand.
 *
 * @see https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest
 */

export interface AppManifestInput {
    name: string;
    /** Homepage URL of the app. */
    url: string;
    /** Where GitHub redirects after creation (must be reachable by the browser). */
    redirectUrl: string;
    /** Webhook URL GitHub posts events to. */
    webhookUrl?: string;
    /** OAuth callback URLs for "Sign in with GitHub" (must match the redirect_uri used at sign-in). */
    callbackUrls?: string[];
    /**
     * Where GitHub sends people after they install (or update) the App. Without it they stay on github.com and
     * never come back to the dashboard.
     */
    setupUrl?: string;
    /** Also request read access to organization Projects (v2), so policies can be defined per project. */
    withProjects?: boolean;
    /** Optional GitHub surfaces the operator wants enabled on the App (actions, deployments, security...). */
    features?: string[];
    description?: string;
    public?: boolean;
}

export interface AppManifest {
    name: string;
    url: string;
    description: string;
    public: boolean;
    redirect_url: string;
    callback_urls: string[];
    setup_url?: string;
    setup_on_update?: boolean;
    request_oauth_on_install: boolean;
    /** Left out when no public address exists: GitHub refuses a webhook it cannot reach (localhost). */
    hook_attributes?: { url: string; active: boolean };
    default_permissions: Record<string, string>;
    default_events?: string[];
}

/** Permissions the agent platform needs: issues, PRs, repo contents, and checks for review verdicts. */
export const DEFAULT_APP_PERMISSIONS: Record<string, string> = {
    metadata: 'read',
    contents: 'write',
    issues: 'write',
    pull_requests: 'write',
    checks: 'write',
};

/**
 * Events the App subscribes to. `installation` and `installation_repositories` are deliberately NOT
 * listed: GitHub delivers them to every App automatically and REJECTS a manifest that lists them
 * ("Default events unsupported"). Every event here must also be covered by DEFAULT_APP_PERMISSIONS.
 */
export const DEFAULT_APP_EVENTS = [
    'issues',
    'issue_comment',
    'pull_request',
    'pull_request_review',
    'pull_request_review_comment',
];

/**
 * Optional GitHub surfaces. Each adds the repository/organization permissions and the events the platform can use.
 * The manifest is the only place that can request them: adding one later means updating the App on GitHub and
 * re-installing it, so the dashboard explains the trade-off.
 */
export const APP_FEATURES = {
    actions: {
        label: 'Actions workflows',
        description: 'Read and re-run workflow runs, and follow checks on agent branches.',
        permissions: { actions: 'read', workflows: 'write' },
        events: ['workflow_run', 'workflow_job'],
    },
    deployments: {
        label: 'Deployments and environments',
        description: 'Read deployment status and manage environments for test and release runs.',
        permissions: { deployments: 'write', environments: 'write' },
        events: ['deployment', 'deployment_status'],
    },
    security: {
        label: 'Security alerts',
        description: 'Read code scanning, Dependabot and secret scanning alerts.',
        permissions: { security_events: 'read', vulnerability_alerts: 'read', dependabot_alerts: 'read', secret_scanning_alerts: 'read' },
        events: ['code_scanning_alert', 'dependabot_alert', 'secret_scanning_alert'],
    },
    discussions: {
        label: 'Discussions',
        description: 'Read discussions and answer or open them as work.',
        permissions: { discussions: 'write' },
        events: ['discussion', 'discussion_comment'],
    },
    packages: {
        label: 'Packages',
        description: 'Read package registries linked to the organization.',
        permissions: { packages: 'read' },
        events: ['registry_package'],
    },
    members: {
        label: 'Members and teams',
        description: 'Read organization members, teams and membership changes.',
        permissions: { members: 'read' },
        events: ['member', 'membership', 'team'],
    },
    projects: {
        label: 'Projects (v2)',
        description: 'Read organization Projects boards and items for board-scoped policies.',
        permissions: { organization_projects: 'read' },
        events: ['projects_v2', 'projects_v2_item'],
    },
    'merge-queue': {
        label: 'Merge queue',
        description: 'Follow merge-group checks and queue state.',
        permissions: { checks: 'write' },
        events: ['merge_group'],
    },
    pages: {
        label: 'Pages',
        description: 'Follow Pages builds for documentation projects.',
        permissions: { pages: 'write' },
        events: ['page_build'],
    },
    releases: {
        label: 'Releases',
        description: 'Read and react to published releases.',
        permissions: { contents: 'write' },
        events: ['release'],
    },
    statuses: {
        label: 'Commit statuses',
        description: 'Read and write classic commit statuses as well as checks.',
        permissions: { statuses: 'write' },
        events: ['status'],
    },
    rulesets: {
        label: 'Branch protection and rulesets',
        description: 'Read branch protection rules and rulesets.',
        permissions: { administration: 'read' },
        events: ['branch_protection_rule'],
    },
} as const satisfies Record<string, { label: string; description: string; permissions: Record<string, string>; events: string[] }>;

export type AppFeature = keyof typeof APP_FEATURES;

/** Permissions and events for the selected optional features, merged with the defaults. */
export function appAccessFor(features: readonly string[] | undefined, withProjects = false): { permissions: Record<string, string>; events: string[] } {
    const selected = new Set([...(features ?? []), ...(withProjects ? ['projects'] : [])]);
    const permissions: Record<string, string> = { ...DEFAULT_APP_PERMISSIONS };
    const events = new Set(DEFAULT_APP_EVENTS);
    for (const id of selected) {
        const feature = APP_FEATURES[id as AppFeature];
        if (!feature) continue;
        Object.assign(permissions, feature.permissions);
        for (const event of feature.events) events.add(event);
    }
    return { permissions, events: [...events] };
}

export function buildAppManifest(input: AppManifestInput): AppManifest {
    const access = appAccessFor(input.features, input.withProjects === true);
    return {
        name: input.name,
        url: input.url,
        description: input.description ?? 'Self-hosted coding-agent platform',
        public: input.public ?? false,
        redirect_url: input.redirectUrl,
        callback_urls: input.callbackUrls ?? [],
        ...(input.setupUrl ? { setup_url: input.setupUrl, setup_on_update: true } : {}),
        // Installing the App must not trigger a sign-in; users sign in explicitly from the dashboard.
        request_oauth_on_install: false,
        // GitHub validates the hook URL when the App is created and rejects localhost and private addresses.
        // Without a public one the App is created without a webhook (nothing could be delivered anyway).
        // Subscribe to the events even when no public webhook exists yet: an App created locally is later pointed at a
        // tunnel/domain, and GitHub does not add subscriptions when only the hook URL changes.
        default_events: access.events,
        ...(input.webhookUrl && isPublicUrl(input.webhookUrl) ? { hook_attributes: { url: input.webhookUrl, active: true } } : {}),
        default_permissions: access.permissions,
    };
}

// Re-exported: the check itself is platform-neutral (see core/net).
export { isPublicUrl } from '@/core/net/public-url';
import { isPublicUrl } from '@/core/net/public-url';

const PERMISSION_RANK: Record<string, number> = { read: 1, write: 2, admin: 3 };

/** What the platform needs from a GitHub App someone else created: issues/PRs/contents, and the events that drive it. */
export function assessApp(app: { permissions?: Record<string, string> | null; events?: string[] | null }, features?: readonly string[]): string[] {
    const warnings: string[] = [];
    const access = appAccessFor(features);
    for (const [name, wanted] of Object.entries(access.permissions)) {
        const have = app.permissions?.[name];
        if (!have || (PERMISSION_RANK[have] ?? 0) < (PERMISSION_RANK[wanted] ?? 0)) {
            warnings.push(`The App needs the “${name}” permission set to ${wanted}${have ? ` (it is ${have})` : ' (it has none)'}.`);
        }
    }
    const events = new Set(app.events ?? []);
    const missing = access.events.filter((event) => !events.has(event));
    if (missing.length) warnings.push(`The App is not subscribed to: ${missing.join(', ')}. Without them the bot cannot see mentions, comments or pull requests.`);
    return warnings;
}

/**
 * Where the browser POSTs the manifest (personal account or organization).
 *
 * `state` MUST be appended as a query parameter: GitHub only hands it back on the redirect if it was
 * part of this URL, and our callback refuses any redirect without the state we issued (CSRF guard).
 */
export function manifestActionUrl(webUrl: string, owner?: string | null, state?: string): string {
    const base = webUrl.replace(/\/+$/, '');
    if (owner && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) {
        throw new Error('Not a valid GitHub organization login');
    }
    const url = owner ? `${base}/organizations/${owner}/settings/apps/new` : `${base}/settings/apps/new`;
    return state ? `${url}?state=${encodeURIComponent(state)}` : url;
}

export function installUrl(webUrl: string, slug: string): string {
    return `${webUrl.replace(/\/+$/, '')}/apps/${slug}/installations/new`;
}

/**
 * The slug of a GitHub App from whatever an operator has at hand: the bare name, the public page
 * (`github.com/apps/atlas`) or a settings page (`github.com/settings/apps/atlas`,
 * `github.com/organizations/acme/settings/apps/atlas`), with or without a trailing path. Null when it is none of those.
 */
export function parseAppRef(ref: string): string | null {
    const value = ref.trim().replace(/^@/, '');
    if (!value) return null;
    const SLUG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
    if (SLUG.test(value)) return value.toLowerCase();
    let url: URL;
    try {
        url = new URL(value.includes('://') ? value : `https://${value}`);
    } catch {
        return null;
    }
    const parts = url.pathname.split('/').filter(Boolean);
    const at = parts.findIndex((part, index) => part === 'apps' && (index === 0 || parts[index - 1] === 'settings'));
    const slug = at >= 0 ? parts[at + 1] : undefined;
    return slug && SLUG.test(slug) ? slug.toLowerCase() : null;
}

/** Where the App's own settings page is (the page with "Generate a private key"): personal or organization. */
export function appSettingsUrl(webUrl: string, slug: string, owner: { login?: string; type?: string } | null | undefined): string {
    const base = webUrl.replace(/\/+$/, '');
    return owner?.type === 'Organization' && owner.login ? `${base}/organizations/${owner.login}/settings/apps/${slug}` : `${base}/settings/apps/${slug}`;
}
