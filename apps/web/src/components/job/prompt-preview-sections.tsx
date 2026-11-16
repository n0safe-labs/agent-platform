import type { PromptPreview, PromptSection, PromptTool } from '@agent-platform/api-contracts';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { cn } from '@/lib/utils';

/** One part of the prompt: its size, whether it is on, and the text itself on demand. */
export function PromptSectionList({ sections }: { sections: readonly PromptSection[] }) {
    return (
        <ol className="grid gap-1" aria-label="Prompt sections">
            {sections.map((section) => (
                <li key={section.id}>
                    <details className={cn('rounded-md border px-2 py-1.5', !section.included && 'opacity-60')}>
                        <summary className="flex cursor-pointer items-center gap-2 text-sm">
                            <span className="min-w-0 flex-1 truncate font-medium">{section.label}</span>
                            {section.included ? (
                                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{section.tokens} tok · {section.chars} ch</span>
                            ) : (
                                <Badge variant="outline" className="shrink-0 text-[10px]">{section.reason ?? 'off'}</Badge>
                            )}
                        </summary>
                        {section.text ? <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs text-muted-foreground">{section.text}</pre> : null}
                    </details>
                </li>
            ))}
        </ol>
    );
}

/** Every tool the role can be offered, and whether this project's preset lets the run have it. */
export function PromptToolList({ tools }: { tools: readonly PromptTool[] }) {
    const groups = [
        { source: 'native' as const, label: 'Agent tools' },
        { source: 'platform' as const, label: 'Platform tools' },
    ];
    return (
        <div className="grid gap-2">
            {groups.map((group) => {
                const entries = tools.filter((tool) => tool.source === group.source);
                if (!entries.length) return null;
                return (
                    <div key={group.source} className="grid gap-1">
                        <h4 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{group.label}</h4>
                        <div className="flex flex-wrap gap-1">
                            {entries.map((tool) => (
                                <Badge key={`${tool.source}-${tool.name}`} variant={tool.offered ? 'secondary' : 'outline'} className={cn('font-mono text-[10px]', !tool.offered && 'line-through opacity-60')} title={tool.offered ? `${tool.access} access` : `Not offered (${tool.access} access)`}>
                                    {tool.name}
                                </Badge>
                            ))}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

/** The whole preview: the estimate, what it costs by budget, the tools, the ranked context and the exact text. */
export function PromptPreviewBody({ preview }: { preview: PromptPreview }) {
    return (
        <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                <Cost label="Prompt" value={preview.tokenEstimate} />
                <Cost label="Sections" value={preview.budgets.sectionTokens} />
                <Cost label="Memory" value={preview.budgets.memoryTokens} />
                <Cost label="Knowledge" value={preview.budgets.knowledgeTokens} />
            </div>

            {preview.warnings.length ? (
                <ul className="grid gap-1" aria-label="Prompt warnings">
                    {preview.warnings.map((warning) => (
                        <li key={`${warning.section}-${warning.tokens}`} className="rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-xs">
                            {warning.message}
                        </li>
                    ))}
                </ul>
            ) : null}

            <section className="grid gap-2" aria-label="Prompt sections">
                <h3 className="text-sm font-medium">Sections</h3>
                <PromptSectionList sections={preview.sections} />
            </section>

            <section className="grid gap-2" aria-label="Tools">
                <h3 className="text-sm font-medium">Tools</h3>
                <PromptToolList tools={preview.tools} />
            </section>

            {preview.memory.length ? (
                <section className="grid gap-1" aria-label="Memories offered">
                    <h3 className="text-sm font-medium">Memories offered</h3>
                    <ul className="grid gap-1 text-xs text-muted-foreground">
                        {preview.memory.map((memory) => (
                            <li key={memory.id} className="truncate">
                                {memory.pinned ? '📌 ' : ''}{memory.title} <span className="opacity-60">({memory.scope}, {memory.tokens} tok)</span>
                            </li>
                        ))}
                    </ul>
                </section>
            ) : null}

            <details className="rounded-md border">
                <summary className="cursor-pointer px-2 py-1.5 text-sm font-medium">The exact prompt {preview.redacted ? <Badge variant="outline" className="ml-2 text-[10px]">secrets redacted</Badge> : null}</summary>
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words border-t p-2 font-mono text-xs">{preview.prompt}</pre>
            </details>
        </div>
    );
}

function Cost({ label, value }: { label: string; value: number }) {
    return (
        <div className="rounded-md border px-2 py-1.5">
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
            <div className="tabular-nums font-medium">{value.toLocaleString()} <span className="text-[11px] text-muted-foreground">tokens</span></div>
        </div>
    );
}
