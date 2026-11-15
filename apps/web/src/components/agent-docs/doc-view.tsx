/** Read-only rendering of a generated agent document and of a harness-to-harness diff. */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { CheckIcon, ClipboardCopyIcon, DownloadIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Notice, StatusBadge, toast } from '@/components/app/kit';
import type { AgentDoc, AgentDocDiff, AgentDocSetting } from '@/lib/agent-docs';
import { downloadText } from '@/lib/studio';
import { cn } from '@/lib/utils';

const SOURCE_LABEL: Record<string, string> = {
    project: 'this project',
    global: 'organisation',
    env: 'environment',
    default: 'default',
};

function CopyButton({ text, label }: { text: string; label: string }) {
    const [done, setDone] = useState(false);
    return (
        <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
                navigator.clipboard?.writeText(text).then(
                    () => { setDone(true); setTimeout(() => setDone(false), 1500); },
                    () => toast.error('Could not copy'),
                );
            }}
        >
            {done ? <CheckIcon /> : <ClipboardCopyIcon />}
            {done ? 'Copied' : label}
        </Button>
    );
}

function Block({ title, description, actions, children }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode }) {
    return (
        <Card>
            <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="grid gap-1">
                        <CardTitle>{title}</CardTitle>
                        {description ? <CardDescription>{description}</CardDescription> : null}
                    </div>
                    {actions}
                </div>
            </CardHeader>
            <CardContent>{children}</CardContent>
        </Card>
    );
}

function Bullets({ items, empty }: { items: readonly string[]; empty: string }) {
    if (!items.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
    return (
        <ul className="grid gap-1.5 text-sm">
            {items.map((item) => <li key={item} className="flex gap-2"><span aria-hidden="true" className="text-muted-foreground">•</span><span className="min-w-0 break-words">{item}</span></li>)}
        </ul>
    );
}

function SettingValue({ setting }: { setting: AgentDocSetting }) {
    const value = Array.isArray(setting.value) ? (setting.value.length ? setting.value.join(', ') : 'none') : typeof setting.value === 'boolean' ? (setting.value ? 'on' : 'off') : String(setting.value) || 'empty';
    return <span className="font-mono text-xs break-words">{value}</span>;
}

function Draft({ title, filename, text }: { title: string; filename: string; text: string }) {
    return (
        <div className="rounded-lg border">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
                <span className="text-sm font-medium">{title}</span>
                <div className="flex gap-2">
                    <CopyButton text={text} label="Copy" />
                    <Button type="button" size="sm" variant="outline" onClick={() => downloadText(filename, text)}><DownloadIcon />{filename}</Button>
                </div>
            </div>
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-xs">{text}</pre>
        </div>
    );
}

export function AgentDocView({ doc }: { doc: AgentDoc }) {
    const missingNames = new Set(doc.runtime?.missing.map((issue) => issue.name) ?? []);
    const notAvailable = (doc.runtime?.unavailable ?? []).filter((feature) => !missingNames.has(feature.name));
    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader>
                    <div className="flex flex-wrap items-center gap-2">
                        <CardTitle className="text-xl">{doc.harness.name}</CardTitle>
                        <Badge variant="secondary">v{doc.harness.version}</Badge>
                        <Badge variant="outline">{doc.harness.id}</Badge>
                    </div>
                    <CardDescription>
                        {doc.subtitle} · scope <code>{doc.scope}</code>
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4">
                    {doc.harness.description ? <p className="text-sm">{doc.harness.description}</p> : null}
                    <p className="text-xs text-muted-foreground">Generated {doc.generatedAt}</p>
                    <div>
                        <h3 className="mb-2 text-sm font-semibold">What it can do</h3>
                        <Bullets items={doc.abilities} empty="No abilities were derived." />
                    </div>
                </CardContent>
            </Card>

            <Block
                title="Runtime capabilities"
                description={doc.runtime ? `Checked against "${doc.runtime.name}". False is a fact, not a promise.` : 'The runtime did not answer. The requirements still apply.'}
            >
                <div className="grid gap-4">
                    <div className="flex flex-wrap gap-1.5">
                        {doc.required.length ? doc.required.map((requirement) => <Badge key={requirement} variant="outline">{requirement}</Badge>) : <span className="text-sm text-muted-foreground">The harness declares no required capability.</span>}
                    </div>
                    <div>
                        <h3 className="mb-2 text-sm font-semibold">Available</h3>
                        {doc.runtime?.available.length ? (
                            <div className="flex flex-wrap gap-1.5">{doc.runtime.available.map((name) => <Badge key={name} variant="success">{name}</Badge>)}</div>
                        ) : <p className="text-sm text-muted-foreground">Nothing was published.</p>}
                    </div>
                    {doc.runtime?.missing.length ? (
                        <div>
                            <h3 className="mb-2 text-sm font-semibold">Missing</h3>
                            <div className="grid gap-2">
                                {doc.runtime.missing.map((issue) => (
                                    <div key={issue.requirement} className="rounded-md border border-destructive/40 px-3 py-2 text-sm">
                                        <code className="text-xs">{issue.requirement}</code>
                                        <p className="text-muted-foreground">{issue.reason}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : null}
                    {doc.runtime ? (
                        <div>
                            <h3 className="mb-2 text-sm font-semibold">Not available on this runtime</h3>
                            {notAvailable.length ? (
                                <div className="grid gap-2">
                                    {notAvailable.map((feature) => (
                                        <div key={feature.name} className="rounded-md border px-3 py-2 text-sm">
                                            <code className="text-xs">{feature.name}</code>
                                            <p className="text-muted-foreground">{feature.reason}</p>
                                        </div>
                                    ))}
                                </div>
                            ) : <p className="text-sm text-muted-foreground">The runtime declares nothing unavailable.</p>}
                        </div>
                    ) : null}
                    {doc.runtime?.unverified.length ? (
                        <div>
                            <h3 className="mb-2 text-sm font-semibold">Unverified</h3>
                            <div className="grid gap-2">
                                {doc.runtime.unverified.map((issue) => (
                                    <div key={issue.requirement} className="rounded-md border px-3 py-2 text-sm">
                                        <code className="text-xs">{issue.requirement}</code>
                                        <p className="text-muted-foreground">{issue.reason}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : null}
                </div>
            </Block>

            <Block title="Phases" description={`${doc.phases.length} phase${doc.phases.length === 1 ? '' : 's'}, in the order the spec declares them.`}>
                <div className="grid gap-3">
                    {doc.phases.length ? doc.phases.map((phase) => (
                        <article key={phase.id} className="rounded-lg border p-3">
                            <div className="flex flex-wrap items-center gap-2">
                                <h3 className="font-medium">{phase.name}</h3>
                                <code className="text-xs text-muted-foreground">{phase.id}</code>
                                <Badge variant="secondary">{phase.role}</Badge>
                                {phase.approval !== 'none' ? <Badge variant="warning">approval {phase.approval}</Badge> : null}
                            </div>
                            <dl className="mt-3 grid gap-1.5 text-sm sm:grid-cols-[9rem_1fr]">
                                {phase.requires.length ? <><dt className="text-muted-foreground">Runs after</dt><dd>{phase.requires.join(', ')}</dd></> : null}
                                {phase.triggers.length ? <><dt className="text-muted-foreground">Triggers</dt><dd>{phase.triggers.join(', ')}</dd></> : null}
                                <dt className="text-muted-foreground">Tools</dt>
                                <dd>{phase.tools.effective.length ? <div className="flex flex-wrap gap-1">{phase.tools.effective.map((tool) => <Badge key={tool} variant="outline">{tool}</Badge>)}</div> : 'runtime defaults'}</dd>
                                {phase.tools.deny.length ? <><dt className="text-muted-foreground">Denied</dt><dd><div className="flex flex-wrap gap-1">{phase.tools.deny.map((tool) => <Badge key={tool} variant="destructive">{tool}</Badge>)}</div></dd></> : null}
                                <dt className="text-muted-foreground">Budgets</dt>
                                <dd className="font-mono text-xs">{phase.budgets.maxSteps || '∞'} steps · {phase.budgets.maxMinutes || '∞'} min · {phase.budgets.maxTokens || '∞'} tokens · {phase.budgets.maxCostUsd ? `$${phase.budgets.maxCostUsd}` : '∞'}</dd>
                                <dt className="text-muted-foreground">Output</dt>
                                <dd>{phase.output.format}{phase.output.fields.length ? `: ${phase.output.fields.join(', ')}` : ''}</dd>
                                {phase.stops.length ? <><dt className="text-muted-foreground">Stops when</dt><dd>{phase.stops.join('; ')}</dd></> : null}
                            </dl>
                            <details className="mt-2">
                                <summary className="cursor-pointer text-xs text-muted-foreground">Prompt</summary>
                                <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-2 font-mono text-xs">{phase.prompt || 'No prompt provided.'}</pre>
                            </details>
                        </article>
                    )) : <p className="text-sm text-muted-foreground">No phases declared.</p>}
                </div>
            </Block>

            <Block title="Tools and budgets" description="Phase allowlists add to the harness allowlist; a denylist always wins.">
                <div className="grid gap-4">
                    <dl className="grid gap-1.5 text-sm">
                        <dt className="text-muted-foreground">Harness allowlist</dt>
                        <dd>{doc.tools.allow.length ? doc.tools.allow.join(', ') : 'runtime defaults'}</dd>
                        <dt className="text-muted-foreground">Harness denylist</dt>
                        <dd>{doc.tools.deny.length ? doc.tools.deny.join(', ') : 'none'}</dd>
                        <dt className="text-muted-foreground">Used by at least one phase</dt>
                        <dd>{doc.tools.union.length ? doc.tools.union.join(', ') : 'runtime defaults'}</dd>
                    </dl>
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead><tr className="border-b text-left"><th className="py-1.5 pr-3 font-medium">Phase</th><th className="py-1.5 pr-3 font-medium">Steps</th><th className="py-1.5 pr-3 font-medium">Minutes</th><th className="py-1.5 pr-3 font-medium">Tokens</th><th className="py-1.5 font-medium">Cost</th></tr></thead>
                            <tbody>
                                <tr className="border-b"><td className="py-1.5 pr-3">Harness cap</td><td className="py-1.5 pr-3">{doc.budgets.harnessMaxSteps || 'unlimited'}</td><td className="py-1.5 pr-3">—</td><td className="py-1.5 pr-3">—</td><td className="py-1.5">—</td></tr>
                                {doc.budgets.phases.map((phase) => (
                                    <tr key={phase.id} className="border-b"><td className="py-1.5 pr-3">{phase.id}</td><td className="py-1.5 pr-3">{phase.budgets.maxSteps || '∞'}</td><td className="py-1.5 pr-3">{phase.budgets.maxMinutes || '∞'}</td><td className="py-1.5 pr-3">{phase.budgets.maxTokens || '∞'}</td><td className="py-1.5">{phase.budgets.maxCostUsd ? `$${phase.budgets.maxCostUsd}` : '∞'}</td></tr>
                                ))}
                                <tr><td className="py-1.5 pr-3 font-medium">Total</td><td className="py-1.5 pr-3">{doc.budgets.totals.maxSteps || 'unlimited'}</td><td className="py-1.5 pr-3">{doc.budgets.totals.maxMinutes || 'unlimited'}</td><td className="py-1.5 pr-3">{doc.budgets.totals.maxTokens || 'unlimited'}</td><td className="py-1.5">{doc.budgets.totals.maxCostUsd ? `$${doc.budgets.totals.maxCostUsd}` : 'unlimited'}</td></tr>
                            </tbody>
                        </table>
                    </div>
                </div>
            </Block>

            <Block title="Standards and skills" description="What the agent reads before it starts, and what a good file looks like.">
                <div className="grid gap-4">
                    <Bullets items={doc.standards.expectations} empty="No expectations." />
                    <div>
                        <h3 className="mb-2 text-sm font-semibold">Skills loaded from this scope</h3>
                        <Bullets items={doc.standards.skills.map((skill) => `${skill.name} (${skill.key}): ${skill.description || 'no description'}`)} empty="No platform skill in this scope." />
                    </div>
                    <div>
                        <h3 className="mb-2 text-sm font-semibold">Repository skill locations</h3>
                        <div className="flex flex-wrap gap-1.5">{doc.standards.skillRoots.map((root) => <Badge key={root} variant="outline">{root}/&lt;name&gt;/SKILL.md</Badge>)}</div>
                    </div>
                    <Draft title="AGENTS.md starter" filename="AGENTS.md" text={doc.standards.agentsMdDraft} />
                    <Draft title="SKILL.md starter" filename="SKILL.md" text={doc.standards.skillDraft} />
                </div>
            </Block>

            <Block title="Policies and limits" description="The effective values that shape a run in this scope, and where each one comes from.">
                {doc.policies.length ? (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead><tr className="border-b text-left"><th className="py-1.5 pr-3 font-medium">Setting</th><th className="py-1.5 pr-3 font-medium">Value</th><th className="py-1.5 font-medium">Source</th></tr></thead>
                            <tbody>
                                {doc.policies.map((setting) => (
                                    <tr key={setting.key} className="border-b">
                                        <td className="py-1.5 pr-3"><span className="block">{setting.label}</span><code className="text-xs text-muted-foreground">{setting.key}</code></td>
                                        <td className="py-1.5 pr-3"><SettingValue setting={setting} /></td>
                                        <td className="py-1.5 text-muted-foreground">{SOURCE_LABEL[setting.source] ?? setting.source}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : <p className="text-sm text-muted-foreground">No agent policy setting was readable.</p>}
            </Block>

            <Block title="MCP" description={doc.mcp.required ? 'The harness lists MCP as a required capability.' : 'MCP is optional for this harness.'}>
                {doc.mcp.servers.length ? (
                    <ul className="grid gap-2 text-sm">
                        {doc.mcp.servers.map((server) => (
                            <li key={server.name} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
                                <span className="font-medium">{server.name}</span>
                                <code className="text-xs text-muted-foreground">{server.url}</code>
                                <StatusBadge tone={server.enabled ? 'ok' : 'plain'}>{server.enabled ? 'enabled' : 'disabled'}</StatusBadge>
                            </li>
                        ))}
                    </ul>
                ) : <p className="text-sm text-muted-foreground">No MCP server is registered.</p>}
            </Block>

            <Block title="Approvals" description="When a person decides, and what the platform already allows without one.">
                <div className="grid gap-3 text-sm">
                    <div>
                        <h3 className="mb-2 font-semibold">Per phase</h3>
                        <Bullets items={doc.approvals.phases.map((phase) => `${phase.name}: ${phase.approval === 'before' ? 'a person approves before it runs' : 'a person approves its result'}`)} empty="No phase waits for a person." />
                    </div>
                    <p><span className="text-muted-foreground">Granted without a person: </span>{doc.approvals.autoApprove.length ? doc.approvals.autoApprove.join(', ') : 'nothing'}</p>
                    <p><span className="text-muted-foreground">Credentials it may ask for: </span>{doc.approvals.secrets.length ? doc.approvals.secrets.join(', ') : 'none'}</p>
                    <p className="text-muted-foreground">Every other request — a web host, a budget past the safe limits, a credential, an MCP tool, a bigger worker, a risky action — waits in the inbox for a person.</p>
                </div>
            </Block>

            <Block title="Done means" description="The completion contract the runtime checks before the job counts as finished.">
                <dl className="grid gap-1.5 text-sm">
                    <dt className="text-muted-foreground">Required phases</dt><dd>{doc.completion.requirePhases.join(', ') || 'none'}</dd>
                    <dt className="text-muted-foreground">Required outputs</dt><dd>{doc.completion.requireOutputs.join(', ') || 'none'}</dd>
                    {doc.completion.verifyCommand ? <><dt className="text-muted-foreground">Verify command</dt><dd><code>{doc.completion.verifyCommand}</code></dd></> : null}
                </dl>
                <div className="mt-3"><Bullets items={doc.completion.criteria} empty="No success criterion was written." /></div>
            </Block>
        </div>
    );
}

export function AgentDocDiffView({ diff, from, to }: { diff: AgentDocDiff; from: string; to: string }) {
    return (
        <Card>
            <CardHeader>
                <CardTitle>Compare {from} → {to}</CardTitle>
                <CardDescription>{diff.identical ? 'The two harnesses are identical.' : `${diff.lines.length} difference${diff.lines.length === 1 ? '' : 's'}, in the same words as the document.`}</CardDescription>
            </CardHeader>
            <CardContent>
                {diff.identical ? <Notice tone="ok" title="No difference">Same phases, prompts, tools, budgets and variables.</Notice> : (
                    <ul className="grid gap-1.5 text-sm">
                        {diff.lines.map((line, index) => (
                            <li key={index} className={cn('flex gap-2 rounded-md border px-3 py-1.5', /removed|no longer/.test(line) && 'border-destructive/30', /added|allowed/.test(line) && 'border-success/40')}>
                                <span className="min-w-0 break-words">{line}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </CardContent>
        </Card>
    );
}
