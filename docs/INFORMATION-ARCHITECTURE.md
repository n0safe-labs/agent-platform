# Dashboard information architecture

The sidebar is the map of the dashboard. Every entry must name a place people work, not a feature of a
page that already has one. This audit records what was kept, what was folded into another page, and what
still deserves a route of its own. No routes were added or removed.

## Kept as top-level entries

| Section | Entry | Route | Why it stands alone |
| --- | --- | --- | --- |
| — | Assistant | `/chat` | A conversation, not a record. |
| — | Jobs | `/`, `/board`, `/jobs/*` | The day-to-day surface: list, board and single jobs are one destination. |
| Work | Reviews | `/reviews` | Pull requests the agents reviewed, read as a queue. |
| Work | Delivery | `/delivery` | Release gates, security fixes, previews, rollbacks and changesets. |
| Work | Activity | `/orchestrator` | Live orchestrator state: workers, queue and health. |
| Context | Knowledge | `/knowledge` | What agents may search and remember. |
| Context | Environments | `/environments` | Where agents may run and test code. |
| Inbox | Inbox / Requests | `/approvals`, `/requests`, `/access` | One tab bar; admins see the people queue too. |
| Setup | Integrations | `/plugins`, `/bot`, `/mcp`, `/extensions` | Everything connected, one tab bar. |
| Setup | Studio | `/playbooks`, `/runbooks` | Versioned definitions (harnesses, workflows, skills, prompts, templates) plus runbooks built on them. |
| Setup | Projects | `/repositories` | Repositories, boards and their policies. |
| Setup | Project rules | `/links`, `/scopes`, `/routing` | Cross-platform links, scoped settings, AI routing. |
| Setup | Labs | `/labs` + consoles | Operational consoles for running the platform at scale. |
| Setup | Settings | `/settings` | Platform behaviour and where each value comes from. |
| Admin | Audit | `/audit` | The ledger: grants, tool calls, policy changes, approvals. |
| Admin | People | `/access` | Who may sign in, roles and tokens. |

`Jobs` matches `/`, `/jobs/*` and `/board`, so a bookmarked board or job opens with the sidebar entry lit.
`Studio` matches `/playbooks` and `/runbooks`; `Labs` owns only the consoles still in its catalogue.

## Folded in, hidden from the sidebar, routes left working

| Page | Route | New home | Why |
| --- | --- | --- | --- |
| Board | `/board` | Jobs (List / Board tabs) | Same records, same filters, a second layout. Deep links keep working. |
| Runbooks | `/runbooks` | Studio header link | Runbooks are another versioned artefact, not a separate department. |
| Compare jobs | `/job-compare` | Job list bulk actions | Reached by selecting exactly two jobs; a top-level entry implied standalone work. |
| Releases center | `/releases-center` | Delivery header link | Release readiness is a Delivery question; Delivery already shows gates and readiness. |
| Time travel | `/time-travel` | Job page replay | Replay starts from a run, never from a blank page. |
| Agent docs | `/agent-docs` | Knowledge header link | The reference agents read belongs with the knowledge they search. |
| Playbooks | `/playbooks` | Studio (first tab) | Playbooks were both a Studio tab and a Labs card; one entry now. |

The Labs catalogue is trimmed to the consoles that are genuinely operational: Capacity, Governance, Safety,
Quality, Tool catalogue and Workflow runs. The four removed cards were either duplicated elsewhere or were
not consoles (playbooks, docs).

## Section labels

`Work`, `Context`, `Inbox`, `Setup`, `Admin`, with the assistant and jobs left unlabelled because they are the
entry point. Each entry has one icon and one tooltip sentence; no entry shares an `id` or destination with
another. Active state and the Inbox/Integrations/Rules tab bars are unchanged.

## Still needs a dedicated page (not built here)

- **Run history for a workflow**: Workflow runs lists and starts runs; per-step history is still read on the job page.
- **Time travel as a destination**: replay currently lives on the job page; a cross-job session index would need its own route.
- **Agent docs editing**: Agent docs is read-only from Knowledge; authoring is a Studio concern that has no tab yet.
- **Compare across more than two runs**: `/job-compare` takes exactly two; a saved comparison set has nowhere to live.

These are noted, not implemented: this pass only removed duplicate entries and put links where pages moved.
