import { useEffect, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { PageHeader } from '@/components/app/kit';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { AuditSearchPanel } from '@/components/governance/audit-search';
import { CoveragePanel } from '@/components/governance/coverage-panel';
import { LicenseChecklist } from '@/components/governance/license-checklist';
import { PolicyEditor } from '@/components/governance/policy-editor';
import { RbacMatrixPanel } from '@/components/governance/rbac-matrix';
import { ResidencyPanel } from '@/components/governance/residency-panel';
import { ScanPanel } from '@/components/governance/scan-panel';
import { StatusCards } from '@/components/governance/status-cards';
import { useAuth } from '@/lib/auth';

export const Route = createFileRoute('/governance')({
    head: () => ({ meta: [{ title: 'Governance · Agent Platform' }] }),
    component: GovernancePage,
});

const SECTIONS = [
    { id: 'policy', label: 'Policy as code' },
    { id: 'coverage', label: 'Coverage' },
    { id: 'access', label: 'Access matrix' },
    { id: 'residency', label: 'Residency' },
    { id: 'audit', label: 'Audit search' },
    { id: 'scan', label: 'PII / secrets' },
    { id: 'licences', label: 'Licences' },
    { id: 'status', label: 'Operations' },
];

function GovernancePage() {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const { isAdmin } = useAuth();

    if (!mounted) return <Skeleton className="h-48 w-full" />;

    return (
        <div>
            <PageHeader
                title="Governance"
                description="Policies, access, residency intent, audit search and local review aids. Sections that the server does not enforce say so; nothing here invents a control."
            />

            <nav aria-label="Governance sections" className="mb-6 flex flex-wrap gap-2">
                {SECTIONS.map((section) => (
                    <a key={section.id} href={`#${section.id}`} className="rounded-md border px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">
                        {section.label}
                    </a>
                ))}
            </nav>

            <div className="grid gap-6">
                <section id="policy" className="scroll-mt-4"><PolicyEditor canWrite={isAdmin} /></section>
                <section id="coverage" className="scroll-mt-4"><CoveragePanel /></section>
                <section id="access" className="scroll-mt-4"><RbacMatrixPanel isAdmin={isAdmin} /></section>
                <section id="residency" className="scroll-mt-4"><ResidencyPanel canWrite={isAdmin} /></section>
                <section id="audit" className="scroll-mt-4"><AuditSearchPanel isAdmin={isAdmin} /></section>
                <section id="scan" className="scroll-mt-4"><ScanPanel /></section>
                <section id="licences" className="scroll-mt-4"><LicenseChecklist /></section>
                <section id="status" className="scroll-mt-4"><StatusCards /></section>
            </div>
        </div>
    );
}
