import { ListChecksIcon, SparklesIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { cn } from '@/lib/utils';

/** The two switches that change how this conversation's assistant works; both are saved per conversation. */
export function AgentModes({ autoAgents, planMode, onAutoAgents, onPlanMode, disabled }: { autoAgents: boolean; planMode: boolean; onAutoAgents: (value: boolean) => void; onPlanMode: (value: boolean) => void; disabled?: boolean }) {
    return (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Assistant modes">
            <Button
                type="button"
                size="xs"
                variant={autoAgents ? 'secondary' : 'ghost'}
                className={cn('gap-1', !autoAgents && 'text-muted-foreground')}
                aria-pressed={autoAgents}
                title={autoAgents ? 'Auto sub-agents: the assistant decides and summarizes them' : 'Sub-agents only when you ask'}
                disabled={disabled}
                onClick={() => onAutoAgents(!autoAgents)}
            >
                <SparklesIcon />Auto agents
            </Button>
            <Button
                type="button"
                size="xs"
                variant={planMode ? 'secondary' : 'ghost'}
                className={cn('gap-1', !planMode && 'text-muted-foreground')}
                aria-pressed={planMode}
                title={planMode ? 'Plan first: it proposes a plan you approve' : 'Answer and act directly'}
                disabled={disabled}
                onClick={() => onPlanMode(!planMode)}
            >
                <ListChecksIcon />Plan first
            </Button>
            <span className="text-[11px] text-muted-foreground">
                {planMode ? 'It proposes a plan; nothing runs until you approve.' : autoAgents ? 'It may start sub-agents on its own.' : 'Sub-agents only on request.'}
            </span>
        </div>
    );
}
