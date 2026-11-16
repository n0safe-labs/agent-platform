import { Link } from '@tanstack/react-router';
import { SelectField, SwitchField } from '@/components/app/kit';
import { ALLOW_PRESETS, BLOCK_PRESETS, PathList } from '@/components/typed/path-list';
import { ReachableList, useReachable } from '@/components/links/shared';
import { Section } from '@/components/projects/section';
import type { TabProps } from '@/components/projects/types';
import { TIMEOUTS, WORKER_SIZES } from '@/lib/format';

const num = (value: number | '', fallback = 0) => (value === '' ? fallback : value);

/** Job limits, worker resources, file rules and what the agent may produce. */
export function LimitsTab({ draft, set, where }: TabProps) {
    const destinations = useReachable(where.platform, where.id, 'sub-issues').targets;
    const solver = draft.roles.includes('issue_solver');
    return (
        <div className="grid gap-8">
            <Section title="Limits">
                <div className="grid gap-4 sm:grid-cols-2">
                    <SelectField label="Jobs per day" value={draft.daily} options={[{ value: 0, label: 'No limit' }, ...[5, 10, 25, 50, 100].map((n) => ({ value: n, label: `At most ${n}` }))]} onChange={(daily) => set({ daily: num(daily) })} />
                    <SelectField label="Jobs per month" value={draft.monthly} options={[{ value: 0, label: 'No limit' }, ...[50, 100, 250, 500, 1000].map((n) => ({ value: n, label: `At most ${n}` }))]} onChange={(monthly) => set({ monthly: num(monthly) })} hint="Rolling 30 days." />
                    <SelectField label="Jobs at the same time" value={draft.concurrency} options={[1, 2, 3, 4].map((n) => ({ value: n, label: String(n) }))} onChange={(concurrency) => set({ concurrency: num(concurrency, 1) })} />
                    <SelectField label="Time limit per job" value={draft.timeout} options={TIMEOUTS.map((entry) => ({ value: entry.seconds as number, label: entry.label }))} onChange={(timeout) => set({ timeout: num(timeout, 900) })} />
                    <SelectField
                        label="Steps per run"
                        value={draft.maxSteps}
                        options={[...new Set([20, 40, 60, 100, 200, 500, draft.maxSteps])].sort((a, b) => a - b).map((n) => ({ value: n, label: `At most ${n}` }))}
                        onChange={(maxSteps) => set({ maxSteps: num(maxSteps, 200) })}
                        hint="Model calls the agent may use. On the last one it is told to stop and summarise where it got to, so a long job ends with a report instead of an error."
                    />
                    <SelectField label="Worker size (CPU and memory)" value={draft.size} options={WORKER_SIZES.map((entry) => ({ value: entry.id as string, label: entry.label }))} onChange={(size) => set({ size })} />
                    <SelectField label="Processes per worker" value={draft.pids} options={[...new Set([256, 512, 1024, 2048, draft.pids])].sort((a, b) => a - b).map((n) => ({ value: n, label: String(n) }))} onChange={(pids) => set({ pids: num(pids, 512) })} hint="Caps runaway process creation." />
                </div>
            </Section>

            <Section title="Which files" hint="Changes outside these rules are rejected before anything is pushed. Patterns: docs/ (a folder), *.md (root files), src/**/*.ts style globs.">
                <div className="grid gap-4 sm:grid-cols-2">
                    <PathList label="Only these paths" hint="Empty = anywhere. A change outside these is rejected." value={draft.allowedPaths} onChange={(allowedPaths) => set({ allowedPaths })} presets={ALLOW_PRESETS} />
                    <PathList label="Never these paths" hint="Wins over the list on the left." value={draft.blockedPaths} onChange={(blockedPaths) => set({ blockedPaths })} presets={BLOCK_PRESETS} />
                </div>
            </Section>

            <Section title="What it may produce">
                <SwitchField checked={draft.publishPr} disabled={!solver} onChange={(publishPr) => set({ publishPr })} label="Open a draft pull request with the result" hint="Never merged automatically. A human reviews it." />
                <SwitchField checked={draft.createIssues} onChange={(createIssues) => set({ createIssues })} label="Allow follow-up issues" hint={<>The agent may ask the platform to open issues it finds, on this project or on a linked platform (allowed by <Link to="/links" className="underline">links</Link> with &quot;Sub-issues&quot;).</>} />
                <SwitchField checked={draft.createIssues && draft.subAgents} disabled={!draft.createIssues} onChange={(subAgents) => set({ subAgents })} label="Allow sub-agents" hint={draft.createIssues ? 'Follow-up issues can start their own agents.' : 'Needs follow-up issues.'} />
                {draft.createIssues ? (
                    <div className="grid gap-1.5 rounded-lg border p-3">
                        <p className="text-sm font-medium">Linked destinations for sub-issues</p>
                        {destinations.length ? <ReachableList targets={destinations} /> : <p className="text-xs text-muted-foreground">None: sub-issues can only be created in this project.</p>}
                    </div>
                ) : null}
                {draft.createIssues && draft.subAgents ? (
                    <SelectField small label="At most this many sub-agents per job" value={draft.maxSubAgents} options={[1, 2, 3, 5, 10].map((n) => ({ value: n, label: String(n) }))} onChange={(maxSubAgents) => set({ maxSubAgents: num(maxSubAgents, 2) })} />
                ) : null}
            </Section>
        </div>
    );
}
