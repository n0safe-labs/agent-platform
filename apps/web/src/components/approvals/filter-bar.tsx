/** Type / project / risk / status / age filters for the approval queue. */
import { SlidersHorizontalIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { SelectField } from '@/components/app/kit';
import { AGE_LABEL, DEFAULT_FILTERS, QUEUE_TYPES, QUEUE_TYPE_LABEL, projectLabel } from './queue';
import type { AgeBucket, QueueFilters, QueueType, RiskLevel } from './queue';

const TYPE_OPTIONS = [{ value: 'all' as const, label: 'All types' }, ...QUEUE_TYPES.map((type) => ({ value: type, label: QUEUE_TYPE_LABEL[type] }))];

const RISK_OPTIONS: Array<{ value: RiskLevel | 'all'; label: string }> = [
    { value: 'all', label: 'Any risk' },
    { value: 'critical', label: 'Critical' },
    { value: 'high', label: 'High' },
    { value: 'medium', label: 'Medium' },
    { value: 'low', label: 'Low' },
];

const STATUS_OPTIONS: Array<{ value: QueueFilters['status']; label: string }> = [
    { value: 'pending', label: 'Pending only' },
    { value: 'decided', label: 'Decided only' },
    { value: 'all', label: 'Everything' },
];

const AGE_OPTIONS = (Object.keys(AGE_LABEL) as AgeBucket[]).map((value) => ({ value, label: AGE_LABEL[value] }));

const isDefault = (filters: QueueFilters) => Object.entries(DEFAULT_FILTERS).every(([key, value]) => filters[key as keyof QueueFilters] === value);

export function FilterBar({ filters, onChange, projects, shown, total }: {
    filters: QueueFilters;
    onChange: (filters: QueueFilters) => void;
    projects: Array<string | null>;
    shown: number;
    total: number;
}) {
    const set = <K extends keyof QueueFilters>(key: K, value: QueueFilters[K]) => onChange({ ...filters, [key]: value });

    return (
        <div className="grid gap-3 rounded-lg border bg-card p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="inline-flex items-center gap-1.5 text-sm font-medium">
                    <SlidersHorizontalIcon className="size-4 text-muted-foreground" />
                    Filters
                    <span className="text-xs font-normal text-muted-foreground">({shown} of {total})</span>
                </p>
                {!isDefault(filters) ? (
                    <Button variant="ghost" size="sm" onClick={() => onChange({ ...DEFAULT_FILTERS, type: filters.type })}>
                        <XIcon /> Clear
                    </Button>
                ) : null}
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                <SelectField small label="Type" value={filters.type} options={TYPE_OPTIONS} onChange={(value) => set('type', (value || 'all') as QueueType | 'all')} />
                <SelectField
                    small
                    label="Project"
                    value={filters.project}
                    options={[{ value: 'all', label: 'All projects' }, ...projects.filter((scope): scope is string => Boolean(scope)).map((scope) => ({ value: scope, label: projectLabel(scope) }))]}
                    onChange={(value) => set('project', value || 'all')}
                />
                <SelectField small label="Risk" value={filters.risk} options={RISK_OPTIONS} onChange={(value) => set('risk', (value || 'all') as RiskLevel | 'all')} />
                <SelectField small label="Status" value={filters.status} options={STATUS_OPTIONS} onChange={(value) => set('status', (value || 'pending') as QueueFilters['status'])} />
                <SelectField small label="Age" value={filters.age} options={AGE_OPTIONS} onChange={(value) => set('age', (value || 'any') as AgeBucket)} />
            </div>
        </div>
    );
}
