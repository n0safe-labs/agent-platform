# Platform integration audit

This is the state of the platform plugins and how deeply they are wired into the core. It is deliberately honest:
requested GitHub App permissions are not the same as implemented product features.

## Shared model

Every platform plugin implements `PlatformPlugin` from `@agent-platform/plugin-sdk`:

- **work-source**: work items, scopes, people, labels, projects, webhooks
- **code-host**: clone/push credentials, pull requests, reviews, checks, read-only insights

The core deliberately knows nothing about GitHub, GitLab or Jira. Everything platform-specific is behind the plugin.

## GitHub

### Working today

- GitHub App registration through the manifest flow, personal account or organization.
- One App installed on any number of organizations and user accounts.
- Installation tokens and repository selection shown per installation.
- Repository/org/project/milestone/label dimensions for scoped settings.
- Issues, pull requests, comments, reviews, checks, draft PRs, releases and branches.
- App-only or connected-account identity, plus a machine user for assignment triggers.
- Organization Projects (v2) when requested at App creation.
- Optional capability packs are now selectable at creation:
  `actions`, `deployments`, `security`, `discussions`, `packages`, `members`, `projects`, `merge-queue`, `pages`, `releases`, `statuses`, `rulesets`.
- Effective App permissions and subscribed events are stored and shown in the dashboard.
- Organization installations are grouped, with repository counts and access mode.
- Organization Apps get the correct organization settings link.

### Gaps

- The dashboard now shows recent Actions runs, deployments, releases and open security-alert counts read-only when the App has the permissions. Discussions, packages and Pages are still declaration-only.
- Actions runs can be re-run (all jobs or failed jobs only) or cancelled; open Dependabot, code-scanning and secret-scanning alerts are listed with severity/validity and can be dismissed or resolved with an accepted reason.
- Deployments show their latest real state and environment URL, read from deployment statuses.
- Repository discussions are listed with category, comment count and answered state; the bot can create discussions and reply in them.
- A failed Actions run can be handed to an investigator job from the same card; the job is deduplicated per run.
- Creating/editing deployments is not implemented yet.
- GitHub Teams and organization members are not exposed as a work dimension or policy target yet.
- Organization-level policy defaults rely on the existing dimension-scoped settings; there is no dedicated organization page.
- Multiple GitHub Apps are not supported at once (the platform keeps the latest App).
- App permission changes require an operator to update the App on GitHub and re-install it; the dashboard explains this but cannot do it.
- GitHub Enterprise Server is supported through URL configuration, but feature packs are only validated against github.com manifests.
- Merge queue, rulesets, Pages and deployments are permission/event declarations only.

### Recommended next GitHub features

1. Actions: list runs, inspect logs, re-run failed jobs.
2. Deployments: list environments and deployments, trigger with approval gates.
3. Security: Dependabot/code-scanning/secret-scanning alert cards and fix jobs.
4. Discussions: turn a discussion into a job and reply.
5. Members/teams: team dimension and reviewer routing.
6. Packages: package registry visibility for release jobs.
7. Organization policy page with org-wide defaults.

### Using organizations

1. In **Create bot**, set **Owner** to the organization login. GitHub sends the organization owners to the App-creation confirmation page.
2. Select the optional capability packs the organization approved.
3. After creation, install the App on the organization and choose repositories. The App can be installed on further organizations later without recreating it.
4. Add repository/board policy under **Projects**; use **Scoped settings** for organization-level defaults.
5. If permissions change on GitHub, press **Refresh** on the bot card to re-read them, then re-install where GitHub requires it.

## GitLab

### Working today

- Personal, group or project access token.
- Group and subgroup scopes, project scopes, milestones, epics and labels.
- Issues, merge requests, comments, reviews, draft MRs and pipelines/checks.
- Project or group webhooks, signed with `X-Gitlab-Token`.
- GitLab.com and self-managed through the configured base URL.

### Gaps

- No OAuth application/OAuth install flow; the bot is an access-token account.
- No group-level member/team model; people come from accessible projects.
- Group access tokens and organization-wide settings are not first-class in the UI.
- GitLab CI is read through checks; no pipeline re-run or job-log tool.

## Jira

### Working today

- Work sources, projects and scopes, issues, comments, labels, transitions and links.
- Webhook integration with a secret in the URL.
- Cross-platform links: a Jira ticket can be solved in GitHub/GitLab.

### Gaps

- No organization-level project grouping.
- No Jira Service Management or sprint/board automation beyond the loaded project metadata.
- No Jira user directory beyond the configured API access.

## Cross-platform integration quality

### Good

- The same job, policy, review, publication and event pipeline is used for every platform.
- Work source and code host are independent: Jira → GitHub is a first-class path.
- Platform status, installations, repositories, scopes and capabilities are shown in one dashboard.
- Platform failures are warnings, not crashes.
- Webhook deliveries are logged per platform.
- Package capability packs now share one manifest source of truth.

### Weak

- Platform capability reporting is plugin-specific; there is no single normalized capability matrix for every platform.
- Optional GitHub features are only permission declarations.
- Some dimensions (organization/group) exist for scoped settings but not for every policy surface.
- There is no generic "organization/tenant" entity in the core; each plugin models its own accounts.
- No platform-neutral event for releases, deployments, security alerts or discussions yet.

## Suggested core improvements

1. Add a normalized `PlatformCapabilities` model: `issues`, `pull-requests`, `checks`, `actions`, `deployments`, `security`, `discussions`, `packages`, `projects`, `teams`, `releases`, `merge-queue`, `pages`.
2. Add optional `ShipmentEvent`/`SecurityEvent`/`DiscussionEvent` to `HostEvent`.
3. Add a generic `organization`/`tenant` concept alongside installations.
4. Make GitHub feature packs gate real tools and cards.
5. Add a platform capability matrix page comparing GitHub/GitLab/Jira.
6. Add org-level defaults as a first-class scope for all policies.
