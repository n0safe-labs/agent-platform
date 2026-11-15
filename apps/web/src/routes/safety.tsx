import { createFileRoute } from '@tanstack/react-router';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@n0safe-labs/ui/components/shadcn/tabs';
import { Notice, PageHeader } from '@/components/app/kit';
import { SafetyAuditPanel } from '@/components/safety/audit-panel';
import { EgressEditor } from '@/components/safety/egress-editor';
import { KillSwitchPanel } from '@/components/safety/kill-switch';
import { PolicyEditor } from '@/components/safety/policy-editor';
import { RedactionPanel } from '@/components/safety/redaction-panel';
import { RedTeamPanel } from '@/components/safety/red-team';
import { ScannerPanel } from '@/components/safety/scanner-panel';

export const Route = createFileRoute('/safety')({
    head: () => ({ meta: [{ title: 'Safety console · Agent Platform' }] }),
    component: SafetyPage,
});

const TABS = [
    { value: 'scanner', label: 'Injection rehearsal' },
    { value: 'redaction', label: 'Redaction preview' },
    { value: 'red-team', label: 'Red-team cases' },
    { value: 'policies', label: 'Tool policies' },
    { value: 'egress', label: 'Egress allowlist' },
    { value: 'kill-switch', label: 'Kill switch' },
    { value: 'audit', label: 'Job audit' },
] as const;

function SafetyPage() {
    return (
        <div className="grid gap-6">
            <PageHeader
                title="Safety console"
                description="Rehearse untrusted text, preview redaction, design tool and egress rules, stop running work, and read what recent agents actually did. The rehearsal and document tools run entirely in this browser."
            />
            <Notice tone="info" title="What this page can and cannot do">
                Scanner, redaction, tool policies and the egress allowlist are local: they do not intercept traffic or change an agent. The kill switch and
                job audit use the platform APIs that exist (per-job pause/cancel, schedule toggles, job events). There is no platform-wide stop endpoint.
            </Notice>
            <Tabs defaultValue="scanner">
                <TabsList aria-label="Safety tools" className="max-w-full">
                    {TABS.map((tab) => <TabsTrigger key={tab.value} value={tab.value}>{tab.label}</TabsTrigger>)}
                </TabsList>
                <TabsContent value="scanner" className="mt-4"><ScannerPanel /></TabsContent>
                <TabsContent value="redaction" className="mt-4"><RedactionPanel /></TabsContent>
                <TabsContent value="red-team" className="mt-4"><RedTeamPanel /></TabsContent>
                <TabsContent value="policies" className="mt-4"><PolicyEditor /></TabsContent>
                <TabsContent value="egress" className="mt-4"><EgressEditor /></TabsContent>
                <TabsContent value="kill-switch" className="mt-4"><KillSwitchPanel /></TabsContent>
                <TabsContent value="audit" className="mt-4"><SafetyAuditPanel /></TabsContent>
            </Tabs>
        </div>
    );
}
