# Observability

`GET /metrics` serves Prometheus text exposition (format 0.0.4) for the API process and the job engine.

## Auth

Private by default, never public:

- `Authorization: Bearer $METRICS_TOKEN` — for Prometheus / an OTel Collector's `prometheusreceiver`.
- an administrator session cookie or admin API token — for eyeballing it from the dashboard.

When `METRICS_TOKEN` is unset the token path is off and only administrators can scrape.

```dotenv
# Shared secret for GET /metrics scrapers. Empty = administrators only.
METRICS_TOKEN=
```

`METRICS_TOKEN` is read at request time, so rotating it needs no restart. It is deliberately not part
of the validated env schema: absence is a supported state.

## Series

| Metric | Type | Labels |
| --- | --- | --- |
| `agent_jobs_state` | gauge | `state` (13 lifecycle states) |
| `agent_jobs_queued` | gauge | — |
| `agent_jobs_oldest_queued_age_seconds` | gauge | — |
| `agent_jobs_finished_total` | counter | `outcome` (`succeeded`, `failed`, `cancelled`, `timed_out`) |
| `agent_jobs_tool_calls_total` | counter | — |
| `agent_jobs_steps_total` | counter | — |
| `agent_jobs_cost_usd_total` | gauge | — |
| `agent_jobs_tokens_total` | gauge | `direction` (`input`, `output`, `cached`) |
| `agent_schedules_enabled` | gauge | — |
| `agent_schedules_due` | gauge | — |
| `agent_scheduler_enabled` | gauge | — |
| `agent_runtime_up` | gauge | `runtime` (`docker`, `swarm`, `fake`) |
| `agent_api_uptime_seconds` | gauge | — |

`*_total` counters are "since this process started" (derived from `finished_at` / `created_at` versus
boot), so they reset on restart like any process counter. Labels are a closed set; repository names,
prompts and secrets are never exported.

## OpenTelemetry

Deferred by design: no OTLP metrics exporter was added. An OTel Collector scrapes this endpoint with
`prometheusreceiver` and forwards it as OTLP — one config block, no dependency in the API. Span export
already exists in `modules/agent-jobs/telemetry/otlp-export.ts`.
