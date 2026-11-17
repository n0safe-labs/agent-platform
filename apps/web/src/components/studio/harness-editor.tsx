/** Explain beside the editor: the deterministic spec summary, no network call and no model. */
import { BookOpenIcon } from 'lucide-react';
import { explainHarnessSpec, type HarnessSpec } from '@agent-platform/api-contracts';
import { Notice } from '@/components/app/kit';
import { str } from '@/lib/studio';

const section = 'grid gap-2 rounded-md border p-3';

interface Explanation {
    headline: string;
    paragraphs: string[];
    phases: string[];
    tools: string[];
    budgets: string[];
    checks: string[];
    capabilities: string[];
    risks: Array<{ kind: string; message: string; phaseId: string | null }>;
}

const explanationGroups = (explanation: Explanation) => [
    { label: 'Phases', lines: explanation.phases },
    { label: 'Tools', lines: explanation.tools },
    { label: 'Budgets', lines: explanation.budgets },
    { label: 'Checks', lines: explanation.checks },
    { label: 'Capabilities', lines: explanation.capabilities },
];

/**
 * Explain beside the editor: the same deterministic explanation the API returns, computed from the draft so it
 * moves with the text. Risks keep their own block so an open approval cannot hide in a paragraph.
 */
export function HarnessExplainCard({ spec, error }: { spec: HarnessSpec | null; error?: string }) {
    if (error) return <Notice tone="err" title="Explain needs a valid draft">{error}</Notice>;
    if (!spec) {
        return (
            <section className={section}>
                <p className="flex items-center gap-1.5 text-sm font-medium"><BookOpenIcon className="size-4" /> Explain</p>
                <p className="text-xs text-muted-foreground">No runs yet, and no spec to read. Fix the JSON or fields to see the deterministic summary.</p>
            </section>
        );
    }
    const explanation: Explanation = explainHarnessSpec(spec);
    return (
        <section className={section}>
            <p className="flex items-center gap-1.5 text-sm font-medium"><BookOpenIcon className="size-4" /> Explain this draft</p>
            <p className="text-xs text-muted-foreground">Deterministic summary of the draft; no model call. Risks are highlighted below.</p>
            <p className="text-sm font-medium">{explanation.headline}</p>
            {explanation.paragraphs.map((line) => <p key={line} className="text-xs text-muted-foreground">{line}</p>)}
            <div className="grid gap-0.5 text-xs">
                <p className="font-medium uppercase tracking-wide text-muted-foreground">Risky grants</p>
                {explanation.risks.length ? (
                    <ul className="grid gap-1">
                        {explanation.risks.map((risk) => (
                            <li
                                key={`${risk.kind}-${risk.message}`}
                                className={risk.kind === 'open_approval' || risk.kind === 'hook' ? 'rounded-md border border-destructive/40 px-2 py-1 text-destructive' : 'rounded-md border border-warning/40 px-2 py-1 text-warning'}
                            >
                                <span className="font-medium">{risk.kind.replaceAll('_', ' ')}</span> · {risk.message}
                            </li>
                        ))}
                    </ul>
                ) : <p className="text-muted-foreground">No risky grant detected.</p>}
            </div>
            <details className="text-xs">
                <summary className="cursor-pointer text-muted-foreground">Phases, tools, budgets and checks</summary>
                <div className="grid gap-1.5 pt-1.5">
                    {explanationGroups(explanation).map((group) => (
                        <div key={group.label} className="grid gap-0.5">
                            <p className="font-medium uppercase tracking-wide text-muted-foreground">{group.label}</p>
                            <ul className="grid gap-0.5">{group.lines.map((line) => <li key={line}>{str(line)}</li>)}</ul>
                        </div>
                    ))}
                </div>
            </details>
        </section>
    );
}
