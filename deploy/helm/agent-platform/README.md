# agent-platform Helm chart

Deploys the Agent Platform controller (`api`), the dashboard (`web`), and an
optional PostgreSQL database. The chart is self-contained: it has no subchart
dependencies.

## What runs where

| Workload | Kind | Notes |
| --- | --- | --- |
| `api` | Deployment | NestJS controller on port 3005; `/health` checks the database. |
| `web` | Deployment | TanStack Start SSR server on port 3000. |
| `postgres` | StatefulSet (optional) | `postgres:16-alpine`, one replica, its own PVC. |
| `worker-check` | Job (optional) | Pulls the worker image and checks `node`/`git`/`rg`. Not a job runner. |

Workers are **not** deployed by this chart. The controller dispatches them
through a Docker daemon or a Swarm cluster (`AGENT_WORKER_RUNTIME=docker|swarm`,
`DOCKER_HOST`); the Kubernetes runtime adapter exists in the API but has no
connector and is not registered. With the chart default
`AGENT_WORKER_RUNTIME: "fake"` jobs queue and never run.

## Prerequisites

- Kubernetes 1.25+
- Helm 3.12+
- Images built from `docker/Dockerfile.api`, `docker/Dockerfile.web`, and
  `docker/native-agent/Dockerfile`, pushed to a registry the cluster can pull.
- A default StorageClass, or `persistence.storageClass` /
  `postgres.persistence.storageClass` set explicitly.

`VITE_API_URL` is compiled into the web image at build time. Build the web image
with the public API URL your browser will use:

```sh
docker build -f docker/Dockerfile.web --build-arg VITE_API_URL=https://api.agents.example.com -t registry.example.com/agent-platform-web:0.1.0 .
```

## Install

```sh
helm install agents deploy/helm/agent-platform \
  --namespace agents --create-namespace \
  --set api.image.repository=registry.example.com/agent-platform-api \
  --set api.image.tag=0.1.0 \
  --set web.image.repository=registry.example.com/agent-platform-web \
  --set web.image.tag=0.1.0 \
  --set existingSecret=agents-secrets
```

Omit `existingSecret` to let the chart create one. That requires
`postgres.enabled=true`; with an external database the chart refuses to invent a
`DATABASE_URL` and fails the render.

### Secrets

Do not put secrets in values. Create them out of band:

```sh
kubectl create namespace agents
kubectl -n agents create secret generic agents-secrets \
  --from-literal=database-url='postgresql://postgres:...@db.example.com:5432/agent_platform' \
  --from-literal=agent-encryption-key="$(openssl rand -hex 32)"
```

Expected keys:

| Key | Used by | Notes |
| --- | --- | --- |
| `database-url` | api | Full `postgresql://` URL. |
| `agent-encryption-key` | api | Exactly 64 hex chars; encrypts stored credentials. |
| `postgres-password` | postgres | Only when `postgres.enabled=true`. |

When the chart generates its own Secret it stores these three keys, reuses them
on upgrade via `lookup`, and keeps the Secret on uninstall
(`helm.sh/resource-policy: keep`). Back it up before deleting the namespace.
Because generated values are reused, changing `postgres.auth` does not rotate
the database password; supply `existingSecret` to control credentials.

Extra credentials (GitHub App private key, provider API keys) go through
`api.extraEnv` with `valueFrom.secretKeyRef`, in a Secret you manage.

### URLs and ingress

Set `api.webUrl`, `api.authBaseUrl`, and `api.publicUrl` to the browser-facing
addresses. When `ingress.enabled=true` and they are empty, the chart derives
`WEB_URL`/`AUTH_BASE_URL` from the ingress hosts and TLS setting.

The compose tunnel exposes only `POST /webhooks/<plugin>`; the chart Ingress
exposes the whole API host unless you narrow `ingress.api.path` or add
`nginx.ingress.kubernetes.io/*` annotations. Restrict it if the API must not be
public.

`AUTH_BASE_URL` must stay stable because it is registered on the GitHub App.

## Upgrade

```sh
helm upgrade agents deploy/helm/agent-platform -n agents \
  --reuse-values \
  --set api.image.tag=0.2.0 --set web.image.tag=0.2.0
```

The API runs migrations at container start (`db:migrate && start`). Back up the
database before every upgrade: migrations are forward-only.

## Backup and restore

- Database: `pg_dump` from a pod or an external client. For the bundled database:

  ```sh
  kubectl -n agents exec statefulset/agents-agent-platform-postgres -- \
    pg_dump -U postgres agent_platform > agent-platform.sql
  ```

- Workspaces PVC: contains cloned checkouts under
  `/var/lib/agent-platform/workspaces`. Snapshot the volume or copy with a
  temporary pod; it is working state, not the source of truth.
- Secret: `kubectl -n agents get secret agents-agent-platform -o yaml > secret.yaml`.
  Losing `agent-encryption-key` makes stored provider credentials unreadable.

Restore into a fresh release: create the Secret, install the chart, stop the API
(`kubectl scale deploy/... --replicas=0`), restore the dump, then scale back up.

## Rollback

```sh
helm history agents -n agents
helm rollback agents 2 -n agents
```

Database migrations are not rolled back. Keep a dump taken before the upgrade.

## Autoscaling

`autoscaling.api` and `autoscaling.web` render CPU-based `HorizontalPodAutoscaler`
objects (requires metrics-server). The worker is not autoscaled: there is no
in-cluster worker deployment, and the queue lives in PostgreSQL with no
queue-depth exporter. Do not expect a queue-depth autoscaler; none exists.

`podDisruptionBudget.*` defaults to `minAvailable: 1`. With one replica this
blocks node drains; use at least two replicas or disable the PDB.

## Security defaults

- `runAsNonRoot`, numeric UIDs (api/worker 10001, web 1000, postgres 999)
- `allowPrivilegeEscalation: false`
- `capabilities.drop: [ALL]`
- `seccompProfile: RuntimeDefault`
- `readOnlyRootFilesystem: true`

Writable paths, provided as `emptyDir`/PVC:

| Component | Writable mount |
| --- | --- |
| api | `/tmp`, `/var/lib/agent-platform/workspaces` (PVC) |
| web | `/tmp` |
| postgres | `/var/lib/postgresql/data` (PVC), `/var/run/postgresql`, `/tmp` |
| worker-check | `/tmp`, `/workspace` |

The API image has no `USER` directive; the chart supplies UID 10001. If Bun
writes outside `/tmp` in your image build, set
`api.containerSecurityContext.readOnlyRootFilesystem=false`.

## Honest limits

- The chart has not been exercised end to end against a live cluster. `helm
  lint`/`helm template` and YAML assertions pass; runtime behaviour of
  migrations, Bun under a read-only root, and the official Postgres image as a
  non-root user is untested.
- No in-cluster worker dispatch: Docker and Swarm remain the supported worker
  runtimes. This chart deploys the controller only.
- No queue-depth autoscaler, no worker HPA, no worker PDB.
- Docker Compose and Swarm deployments remain supported and documented in the
  repository README. The chart does not replace them.
- No bundled ingress controller, cert-manager, external-secrets, or monitoring.
  Bring your own.
