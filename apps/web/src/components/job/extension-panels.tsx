import { useQuery } from '@tanstack/react-query';
import { PanelFrame } from '@/components/extensions/panel-frame';
import { orpc } from '@/lib/api';

/** Pages that extensions add to a job (placement `job`), each in its sandbox. */
export function useJobPanels() {
    return useQuery({ ...orpc.extensions.panels.queryOptions({ input: {} }), select: (data) => data.panels.filter((panel) => panel.placement === 'job') });
}

export function ExtensionPanels({ jobId, panels }: { jobId: string; panels: NonNullable<ReturnType<typeof useJobPanels>['data']> }) {
    return (
        <div className="grid gap-5">
            {panels.map((panel) => (
                <section key={`${panel.extensionId}:${panel.id}`} className="grid gap-2">
                    <div>
                        <h3 className="text-sm font-medium">{panel.title}</h3>
                        <p className="text-xs text-muted-foreground">From the extension {panel.extensionName}, shown in a sandbox.</p>
                    </div>
                    <PanelFrame extensionId={panel.extensionId} panelId={panel.id} jobId={jobId} title={`${panel.extensionName}: ${panel.title}`} className="h-[60svh]" />
                </section>
            ))}
        </div>
    );
}
