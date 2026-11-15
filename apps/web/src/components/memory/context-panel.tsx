import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { FileTextIcon, FolderGit2Icon, PinIcon, SparklesIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { EmptyState, Field, ListSkeleton, Notice, SelectField } from '@/components/app/kit';
import { ContextBudgetView } from '@/components/memory/context-budget';
import { InstructionsLinter } from '@/components/memory/instructions-linter';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { citationsFor, CONTEXT_SOURCES } from '@/lib/memory-context';
import { authorLabel, memoryKindLabel, memoryScopesForProject, scopeOptionLabel, type MemoryRecord } from '@/lib/memory';

type Outputs = InferContractRouterOutputs<AppContract>;
type RepositoryConfig = Outputs['agentJobs']['listRepositories']['repositories'][number];

const keyOf = (repo: RepositoryConfig) => `${repo.sourcePlugin}:${repo.repositoryFullName}`;

/**
 * For one project: which memories are in scope, which share words with the task, and what repository guidance and skills
 * a run would load. Standards and skills are explanations only; nothing is fetched or ranked here.
 */
export function ContextPanel({ ready }: { ready: boolean }) {
    const reposQuery = useQuery({ ...orpc.agentJobs.listRepositories.queryOptions({ input: {} }), enabled: ready });
    const memoriesQuery = useQuery({ ...orpc.orchestrator.memories.queryOptions({ input: {} }), enabled: ready });
    const [selectedKey, setSelectedKey] = useState('');
    const [task, setTask] = useState('');

    const repos = reposQuery.data?.repositories ?? [];
    const active = repos.find((repo) => keyOf(repo) === selectedKey) ?? repos[0] ?? null;
    const memories = (memoriesQuery.data?.memories ?? []) as MemoryRecord[];
    const scopes = active ? memoryScopesForProject(active.sourcePlugin, active.repositoryFullName) : [];
    const citations = citationsFor(memories, scopes, task);
    const matchingIds = new Set(citations.matching.map((entry) => entry.memory.id));
    const others = citations.inScope.filter((entry) => !matchingIds.has(entry.memory.id));

    if (!ready || reposQuery.isLoading || memoriesQuery.isLoading) return <ListSkeleton rows={4} />;
    if (reposQuery.isError || memoriesQuery.isError) {
        return (
            <Notice tone="err" title="Could not load the context">
                {(reposQuery.error ?? memoriesQuery.error)?.message}
            </Notice>
        );
    }
    if (!active) {
        return (
            <EmptyState
                icon={<FolderGit2Icon />}
                title="No project to inspect yet"
                action={<Button asChild><Link to="/repositories">Set up a project</Link></Button>}
            >
                Context is assembled per project. Configure a project first, then its instructions, memories and standards show up here.
            </EmptyState>
        );
    }

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <CardTitle>What a run is given</CardTitle>
                    <CardDescription>
                        Read-only transparency for one project. Memories are real; standards and skills are what the worker would look for in the code checkout, explained rather than
                        fetched.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-5">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <SelectField
                            label="Project"
                            value={keyOf(active)}
                            options={repos.map((repo) => ({ value: keyOf(repo), label: `${repo.repositoryFullName} · ${repo.sourcePlugin}` }))}
                            onChange={(next) => setSelectedKey(next === '' ? '' : String(next))}
                        />
                        <Field label="Task or ticket (optional)" htmlFor="context-task" hint="Shared words are shown, not a similarity score: the worker's own lexical ranker decides the final order.">
                            <Input id="context-task" value={task} onChange={(event) => setTask(event.target.value)} placeholder="How do we deploy to staging?" maxLength={500} />
                        </Field>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        Scopes this project draws from:
                        {scopes.map((scope) => <Badge key={scope} variant="outline">{scopeOptionLabel(scope)}</Badge>)}
                    </div>

                    <section className="grid gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-sm font-semibold">Memories</h3>
                            <span className="text-xs text-muted-foreground">{citations.inScope.length} in scope{citations.queryTerms.length ? ` · ${citations.matching.length} share words` : ''}</span>
                        </div>
                        {!citations.inScope.length ? (
                            <p className="text-sm text-muted-foreground">No memory is stored in this project&apos;s scopes yet. Agents add them as they learn; add one in the Memory tab.</p>
                        ) : !task.trim() ? (
                            <ul className="grid gap-2">
                                {citations.inScope.map(({ memory }) => <Citation key={memory.id} memory={memory} matched={[]} />)}
                            </ul>
                        ) : citations.matching.length ? (
                            <ul className="grid gap-2">
                                {citations.matching.map(({ memory, matched }) => <Citation key={memory.id} memory={memory} matched={matched} />)}
                            </ul>
                        ) : (
                            <p className="text-sm text-muted-foreground">No memory in scope shares a word with this task. The worker may still choose one; this page does not imitate its ranking.</p>
                        )}
                        {task.trim() && others.length ? (
                            <details className="rounded-md border p-3">
                                <summary className="cursor-pointer text-sm font-medium">{others.length} other {others.length === 1 ? 'memory' : 'memories'} in scope, with no shared word</summary>
                                <ul className="mt-2 grid gap-2">
                                    {others.map(({ memory }) => <Citation key={memory.id} memory={memory} matched={[]} />)}
                                </ul>
                            </details>
                        ) : null}
                    </section>

                    <section className="grid gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="flex items-center gap-2 text-sm font-semibold"><FileTextIcon className="size-4" aria-hidden="true" />Standard files</h3>
                            <Badge variant="outline">Read-only · from the code checkout</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            Read in this order at the start of a job, keeping the first {CONTEXT_SOURCES.standardsMaxChars.toLocaleString()} characters in total. The dashboard does not fetch
                            or display their content.
                        </p>
                        <ol className="grid gap-2">
                            {CONTEXT_SOURCES.standards.map((standard, index) => (
                                <li key={standard.file} className="flex items-start gap-3 rounded-md border p-2.5 text-sm">
                                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium" aria-hidden="true">{index + 1}</span>
                                    <div className="min-w-0">
                                        <code className="break-all">{standard.file}</code>
                                        <p className="text-xs text-muted-foreground">{standard.note}</p>
                                    </div>
                                </li>
                            ))}
                        </ol>
                    </section>

                    <section className="grid gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="flex items-center gap-2 text-sm font-semibold"><SparklesIcon className="size-4" aria-hidden="true" />Skills</h3>
                            <Badge variant="outline">Read-only · from the code checkout</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            The worker lists at most {CONTEXT_SOURCES.skillMaxListed} skills by name and description, then reads one body only when a task matches. Nothing is fetched or
                            previewed here.
                        </p>
                        <ul className="grid gap-2">
                            {CONTEXT_SOURCES.skillRoots.map((root) => (
                                <li key={root} className="rounded-md border p-2.5 text-sm">
                                    <code className="break-all">{root}/&lt;name&gt;/SKILL.md</code>
                                    <p className="text-xs text-muted-foreground">A skill directory the worker looks for, in order.</p>
                                </li>
                            ))}
                        </ul>
                    </section>
                </CardContent>
            </Card>

            <ContextBudgetView instructions={active.instructions} memories={memories} scopes={scopes} />
            <InstructionsLinter instructions={active.instructions} label={`${active.repositoryFullName} · ${active.sourcePlugin}`} />
        </div>
    );
}

function Citation({ memory, matched }: { memory: MemoryRecord; matched: string[] }) {
    return (
        <li className="rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">{memoryKindLabel(memory.kind)}</Badge>
                <span className="min-w-0 break-words text-sm font-medium">{memory.title}</span>
                {memory.pinned ? <Badge variant="outline" className="gap-1"><PinIcon className="size-3" />Pinned</Badge> : null}
                <code className="break-all text-xs text-muted-foreground">{scopeOptionLabel(memory.scope)}</code>
            </div>
            <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-sm text-muted-foreground">{memory.body}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {matched.length ? (
                    <>
                        <span>Shares words:</span>
                        {matched.map((term) => <Badge key={term} variant="outline">{term}</Badge>)}
                    </>
                ) : (
                    <span>No shared word with this task</span>
                )}
                <span>· by {authorLabel(memory.author)}</span>
                <span>· used {memory.uses}×</span>
                <span>· updated {relativeTime(memory.updatedAt)}</span>
            </div>
        </li>
    );
}
