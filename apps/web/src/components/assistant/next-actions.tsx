import { Link } from '@tanstack/react-router';
import { BookOpenIcon, BriefcaseIcon, GitCompareIcon, ScrollTextIcon, WrenchIcon } from 'lucide-react';
import type { NextAction, NextActionKind } from '@/lib/assistant-suggestions';

const ICON: Record<NextActionKind, typeof WrenchIcon> = {
    run_playbook: ScrollTextIcon,
    open_job: BriefcaseIcon,
    learn_repository: BookOpenIcon,
    compare_jobs: GitCompareIcon,
    triage_issue: WrenchIcon,
};

const className = 'inline-flex max-w-full items-center gap-1.5 rounded-full border bg-card px-2.5 py-1 text-left text-xs text-foreground shadow-xs transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50';

/** One-click next steps under an answer: open the job, run a playbook, learn a repository, compare jobs, triage a failure. */
export function NextActions({ actions, onPrompt }: { actions: NextAction[]; onPrompt: (text: string) => void }) {
    if (!actions.length) return null;
    return (
        <ul className="flex flex-wrap gap-1.5 pt-1" aria-label="Suggested next actions">
            {actions.map((action) => {
                const Icon = ICON[action.kind];
                return (
                    <li key={action.id} className="max-w-full">
                        {action.href ? (
                            <Link to="/jobs/$jobId" params={{ jobId: decodeURIComponent(action.href.replace(/^\/jobs\//, '')) }} className={className} title={action.label}>
                                <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                                <span className="truncate">{action.label}</span>
                            </Link>
                        ) : (
                            <button type="button" className={className} title={action.prompt} onClick={() => action.prompt && onPrompt(action.prompt)}>
                                <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                                <span className="truncate">{action.label}</span>
                            </button>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
