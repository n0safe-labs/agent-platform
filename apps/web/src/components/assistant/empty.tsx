import { Link } from '@tanstack/react-router';
import { BookOpenIcon, BrainIcon, BugIcon, CircleXIcon, FlaskConicalIcon, GitPullRequestIcon, InboxIcon, LayersIcon, TagIcon, PlugIcon, SettingsIcon, SparklesIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { CAPABILITIES, fillProject, type Capability } from '@/lib/assistant';
import { cn } from '@/lib/utils';

const ICON: Record<Capability['id'], typeof BugIcon> = { review: GitPullRequestIcon, test: FlaskConicalIcon, investigate: BugIcon, where: LayersIcon, docs: BookOpenIcon, remember: BrainIcon, latest: GitPullRequestIcon, failed: CircleXIcon, waiting: InboxIcon, release: TagIcon };
const TINT: Record<Capability['id'], string> = {
    review: 'bg-info/10 text-info',
    test: 'bg-success/10 text-success',
    investigate: 'bg-warning/10 text-warning',
    where: 'bg-primary/10 text-primary',
    docs: 'bg-info/10 text-info',
    remember: 'bg-warning/10 text-warning',
    latest: 'bg-info/10 text-info',
    failed: 'bg-destructive/10 text-destructive',
    waiting: 'bg-warning/10 text-warning',
    release: 'bg-success/10 text-success',
};

/** The four things worth trying first: concrete enough to send as-is, and about this platform's pages. */
export const QUICK_PROMPTS = [
    'Compare two recent jobs and tell me what changed',
    'Open the tool catalogue',
    'What is waiting for me?',
    'Summarize the last release',
] as const;

/** First screen of a conversation: what the assistant can do, as tiles that start a message. */
export function CapabilityTour({ project, onPick, compact, disabled }: { project?: string | undefined; onPick: (prompt: string) => void; compact?: boolean | undefined; disabled?: boolean | undefined }) {
    return (
        <div className={cn('grid gap-5', compact ? 'py-2' : 'py-6 sm:py-10')}>
            <div className="grid justify-items-center gap-2 text-center">
                <span className="grid size-11 place-items-center rounded-2xl bg-gradient-to-br from-primary/25 to-primary/5 text-primary ring-1 ring-primary/20"><SparklesIcon className="size-5" aria-hidden="true" /></span>
                <h2 className="text-xl font-semibold tracking-tight">What can I do for you?</h2>
                <p className="max-w-md text-sm text-muted-foreground">Ask in your own words. I look things up, review a change, test an environment or look into a problem, and start the work for you.</p>
                <div className="flex max-w-xl flex-wrap justify-center gap-1.5 pt-1" aria-label="Suggested prompts">
                    {QUICK_PROMPTS.map((prompt) => (
                        <button
                            key={prompt}
                            type="button"
                            disabled={disabled}
                            className="rounded-full border bg-card px-3 py-1 text-xs text-foreground shadow-xs transition-colors hover:border-primary/40 hover:bg-muted focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-60"
                            onClick={() => onPick(fillProject(prompt, project))}
                        >
                            {fillProject(prompt, project)}
                        </button>
                    ))}
                </div>
            </div>
            <ul className={cn('grid gap-2.5', compact ? 'grid-cols-1' : 'sm:grid-cols-2 lg:grid-cols-3')}>
                {CAPABILITIES.map((item) => {
                    const Icon = ICON[item.id];
                    return (
                        <li key={item.id}>
                            <button
                                type="button"
                                disabled={disabled}
                                className="group flex h-full w-full flex-col items-start gap-2 rounded-xl border bg-card p-3.5 text-left shadow-xs transition-all hover:-translate-y-px hover:border-primary/40 hover:shadow-sm focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-60 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
                                onClick={() => onPick(fillProject(item.prompt, project))}
                            >
                                <span className={cn('grid size-8 place-items-center rounded-lg', TINT[item.id])}><Icon className="size-4" aria-hidden="true" /></span>
                                <span className="text-sm font-medium">{item.title}</span>
                                <span className="text-xs leading-snug text-muted-foreground">{fillProject(item.example, project)}</span>
                            </button>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

/** The assistant cannot answer: say why in the operator's words and where to fix it. */
export function NotReadyPanel({ reason }: { reason: string | null }) {
    return (
        <div className="mx-auto grid max-w-md justify-items-center gap-3 rounded-2xl border border-warning/40 bg-warning/5 px-6 py-8 text-center" role="alert">
            <span className="grid size-11 place-items-center rounded-2xl bg-warning/15 text-warning"><TriangleAlertIcon className="size-5" aria-hidden="true" /></span>
            <h2 className="text-lg font-semibold tracking-tight">The assistant is not ready</h2>
            <p className="text-sm text-muted-foreground">{reason ?? 'No AI provider that can chat is available.'}</p>
            <div className="flex flex-wrap justify-center gap-2">
                <Button asChild size="sm"><Link to="/plugins"><PlugIcon />Integrations</Link></Button>
                <Button asChild size="sm" variant="outline"><Link to="/settings"><SettingsIcon />Settings</Link></Button>
            </div>
        </div>
    );
}
