# Deploying on Kubernetes

The Helm chart at `deploy/helm/agent-platform` deploys the controller (`api`),
the dashboard (`web`), and optionally PostgreSQL. It is the Kubernetes path; the
Docker Compose and Swarm deployments documented in the repository README remain
supported.

The chart README covers values and commands in detail. This page is the operator
runbook: what to build, what to configure, what to expect.

## 1. Build and push images

```sh
REGISTRY=registry.example.com/agent-platform
TAG="$(git rev-parse --short HEAD)"

docker build -f docker/Dockerfile.api        -t "$REGISTRY-api:$TAG"        .
docker build -f docker/Dockerfile.web        -t "$REGISTRY-web:$TAG"        \
  --build-arg VITE_API_URL=https://api.agents.example.com .
docker build -f docker/native-agent/Dockerfile -t "$REGISTRY-worker:$TAG"   docker/native-agent

docker push "$REGISTRY-api:$TAG"
docker push "$REGISTRY-web:$TAG"
docker push "$REGISTRY-worker:$TAG"
```

`VITE_API_URL` is baked into the browser bundle. Rebuilding the web image is the
only way to change the API URL the browser calls.

## 2. Create the namespace and Secret

Never put credentials in `values.yaml`. The chart reads one Secret with these
keys:

```sh
kubectl create namespace agents

kubectl -n agents create secret generic agents-secrets \
  --from-literal=database-url='postgresql://postgres:CHANGE_ME@agents-postgres:5432/agent_platform' \
  --from-literal=agent-encryption-key="$(openssl rand -hex 32)" \
  --from-literal=postgres-password='CHANGE_ME'
```

- `database-url` — full URL, including credentials.
- `agent-encryption-key` — 64 hex chars. Losing it makes stored provider
  credentials unreadable; back it up separately from the cluster.
- `postgres-password` — required only while `postgres.enabled=true`.

For an external database, drop `postgres-password`, set `database-url` to the
external server, and use `--set postgres.enabled=false`.

Additional secrets (GitHub App private key, model provider keys) belong in the
same or another Secret, wired through `api.extraEnv`:

```yaml
api:
  extraEnv:
    - name: GITHUB_APP_PRIVATE_KEY
      valueFrom:
        secretKeyRef:
          name: agents-secrets
          key: github-app-private-key
```

## 3. Install

```sh
helm install agents deploy/helm/agent-platform \
  --namespace agents \
  --set api.image.repository=registry.example.com/agent-platform-api \
  --set api.image.tag="$TAG" \
  --set web.image.repository=registry.example.com/agent-platform-web \
  --set web.image.tag="$TAG" \
  --set existingSecret=agents-secrets \
  --set api.webUrl=https://agents.example.com \
  --set api.authBaseUrl=https://api.agents.example.com \
  --set api.publicUrl=https://api.agents.example.com \
  --set ingress.enabled=true \
  --set ingress.className=nginx \
  --set ingress.web.host=agents.example.com \
  --set ingress.api.host=api.agents.example.com \
  --set 'ingress.tls[0].secretName=agents-tls' \
  --set 'ingress.tls[0].hosts[0]=agents.example.com' \
  --set 'ingress.tls[0].hosts[1]=api.agents.example.com'
```

Install cert-manager or provide the TLS Secret yourself; the chart only
references it.

Verify:

```sh
kubectl -n agents rollout status deploy/agents-agent-platform-api
kubectl -n agents rollout status deploy/agents-agent-platform-web
kubectl -n agents port-forward svc/agents-agent-platform-api 9005:3005
curl -fsS http://127.0.0.1:9005/health
```

`/health` returns 503 when the database is unreachable. The API liveness probe
is TCP on purpose: a database outage must not restart the controller.

## 4. Workers and job execution

**In-cluster worker execution is not wired.** The controller creates workers
through a Docker daemon or Swarm (`AGENT_WORKER_RUNTIME=docker|swarm`,
`DOCKER_HOST`). The Kubernetes adapter in
`apps/api/src/modules/agent-jobs/runtime-adapters/kubernetes.adapter.ts` has no
connector and is not registered, and the env schema does not accept
`kubernetes`.

Consequences:

- The chart defaults `AGENT_WORKER_RUNTIME` to `fake`. Jobs queue and never run.
- To run jobs, point the controller at an external Docker/Swarm daemon and set
  `AGENT_WORKER_RUNTIME` accordingly. That daemon is outside this chart, and
  exposing its API over TCP without TLS grants root-equivalent access; keep it on
  a private network or use `DOCKER_HOST=ssh://...` where the image supports it.
- `worker.checkJob.enabled=true` only pulls the worker image and checks its
  toolchain. It is not a job runner and does not scale.

There is no queue-depth autoscaler. The queue lives in PostgreSQL and exposes no
metrics endpoint usable by a KEDA/HPA external metric.

## 5. Autoscaling and availability

CPU-based HPAs are available for `api` and `web`:

```sh
--set autoscaling.api.enabled=true --set autoscaling.api.minReplicas=2 --set autoscaling.api.maxReplicas=6
--set autoscaling.web.enabled=true --set autoscaling.web.minReplicas=2 --set autoscaling.web.maxReplicas=4
```

Requires metrics-server. The API is CPU-heavy when cloning repositories and
serving SSE; the web tier is mostly SSR. Neither HPA reacts to job queue depth,
and the worker has no HPA or PDB because it is not a Kubernetes workload.

PDBs default to `minAvailable: 1`. At one replica this blocks node drains. Run
at least two API and two web replicas in production, with pod anti-affinity if
nodes are not already spread.

## 6. Storage

| Volume | Default | Purpose |
| --- | --- | --- |
| `<release>-workspaces` | 20Gi RWO | Cloned checkouts and patch staging for the controller. |
| Postgres `data-<name>-0` | 10Gi RWO | Database files when `postgres.enabled=true`. |

The workspaces volume is disposable working state; the database is not. Both
default to the cluster's default StorageClass. Set
`persistence.storageClass` and `postgres.persistence.storageClass` explicitly
for production.

`persistence.existingClaim` reuses a pre-provisioned PVC; it must be writable by
UID 10001.

## 7. Security posture

Defaults:

- non-root, numeric UIDs (api 10001, web 1000, postgres 999, worker 10001)
- `allowPrivilegeEscalation: false`
- all Linux capabilities dropped
- `seccompProfile: RuntimeDefault`
- `readOnlyRootFilesystem: true`

Writable mounts supplied by the chart: `/tmp` for api/web/postgres,
`/var/lib/agent-platform/workspaces` for api, `/var/lib/postgresql/data` and
`/var/run/postgresql` for postgres.

Caveats:

- The API image has no `USER` line; the chart imposes UID 10001. If Bun needs a
  writable path outside `/tmp` in your build, set
  `api.containerSecurityContext.readOnlyRootFilesystem=false`.
- The official Postgres image as UID 999 with an `fsGroup` relies on nested
  `PGDATA`. This combination has not been run against a real cluster here.
- The chart does not create NetworkPolicies. Add one that allows ingress
  controller -> web/api, web -> api is not required at runtime (the browser
  calls the API directly), and api -> postgres only.

The compose tunnel deliberately exposes only `POST /webhooks/<plugin>`. The
chart Ingress forwards the entire API host. Narrow `ingress.api.path` or add
annotations if the API must not be public.

## 8. Upgrade, backup, rollback

Back up before upgrading. The API applies migrations on start and they are
forward-only.

```sh
kubectl -n agents exec statefulset/agents-agent-platform-postgres -- \
  pg_dump -U postgres agent_platform | gzip > "agent-platform-$(date +%F).sql.gz"

helm upgrade agents deploy/helm/agent-platform -n agents --reuse-values \
  --set api.image.tag="$NEW_TAG" --set web.image.tag="$NEW_TAG"

helm history agents -n agents
helm rollback agents <revision> -n agents   # code only; restore the dump to undo schema changes
```

Also back up the Secret containing `agent-encryption-key`; without it, stored
credentials cannot be decrypted after a restore.

## 9. What is not tested

- No end-to-end run on a live cluster. Validation is `helm lint` plus
  `helm template` across default, ingress+HPA+worker-check, and
  external-database+existing-PVC variants, with YAML assertions on security
  contexts, probes, and resource limits.
- Migrations on first boot, Bun with a read-only root filesystem, and Postgres
  init as a non-root user with a fresh PVC are untested.
- Ingress controller behaviour, TLS issuance, and DNS are environment-specific.
- Worker execution, worker autoscaling, and backups are outside the chart; the
  commands above are runbook guidance, not tested automation.

Compose remains the tested self-hosted path. Use the chart when you need
Kubernetes primitives (HPA, PDB, Ingress, PVC) and accept the untested edges
above.
