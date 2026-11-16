import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ScanTextIcon } from 'lucide-react';
import type { PromptSectionToggles } from '@agent-platform/api-contracts';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { EmptyState, Notice, SwitchField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { PromptPreviewBody } from './prompt-preview-sections';

const TOGGLE_LABELS: Array<{ key: keyof PromptSectionToggles; label: string; hint: string }> = [
    { key: 'memory', label: 'Memory', hint: 'What earlier runs learned about this project.' },
    { key: 'knowledge', label: 'Knowledge', hint: 'The knowledge tools and the instructions to search them.' },
    { key: 'environments', label: 'Environments', hint: 'Where a test run may reach.' },
    { key: 'extensions', label: 'Extensions', hint: 'Text installed extensions add to the prompt.' },
];

/**
 * "What will the agent be told?" The exact prompt a job gets, its sections, tools, budgets and token estimate, with a
 * warning before a run when a section is oversized. Toggles are per project and apply to the next run.
 */
export function PromptPreviewViewer({ jobId, className }: { jobId: string; className?: string }) {
    const { isMember, canWrite } = useAuth();
    const queryClient = useQueryClient();
    const query = useQuery({
        ...orpc.promptPreview.forJob.queryOptions({ input: { jobId } }),
        enabled: isMember && Boolean(jobId),
        retry: false,
    });
    const save = useMutation(
        orpc.promptPreview.setSections.mutationOptions({
            onSuccess: () => {
                toast.success('Prompt sections saved for this project');
                void invalidateRouters(queryClient, 'promptPreview');
                void query.refetch();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!isMember) return null;
    if (query.isLoading) return <p className="text-sm text-muted-foreground">Building the prompt preview…</p>;
    if (query.isError) return <Notice tone="err" title="Could not build the preview">{query.error.message}</Notice>;
    if (!query.data) return <EmptyState icon={<ScanTextIcon />} title="No preview">The prompt is built when a job is queued.</EmptyState>;

    const preview = query.data;
    const change = (key: keyof PromptSectionToggles, value: boolean) => save.mutate({ scope: preview.scope, toggles: { ...preview.toggles, [key]: value } });

    return (
        <section className={className} aria-label="Prompt preview">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium">Prompt preview</h2>
                    <p className="text-xs text-muted-foreground">
                        {preview.repository} · {preview.role} · about {preview.tokenEstimate.toLocaleString()} tokens
                    </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => void query.refetch()} disabled={query.isFetching}>
                    Refresh
                </Button>
            </div>

            <div className="mb-4 grid gap-2 sm:grid-cols-2">
                {TOGGLE_LABELS.map((toggle) => (
                    <SwitchField
                        key={toggle.key}
                        checked={preview.toggles[toggle.key]}
                        onChange={(value) => change(toggle.key, value)}
                        label={toggle.label}
                        hint={toggle.hint}
                        disabled={!canWrite || save.isPending}
                    />
                ))}
            </div>

            <PromptPreviewBody preview={preview} />
        </section>
    );
}
