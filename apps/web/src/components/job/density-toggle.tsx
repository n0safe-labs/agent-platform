import { Rows3Icon, Rows4Icon } from 'lucide-react';
import { ToggleGroup, ToggleGroupItem } from '@n0safe-labs/ui/components/shadcn/toggle-group';
import { parseJobDensity, type JobDensity } from '@/lib/job-density';

/** Comfortable or compact rows: the same columns, a shorter row. */
export function DensityToggle({ value, onChange }: { value: JobDensity; onChange: (density: JobDensity) => void }) {
    return (
        <ToggleGroup type="single" variant="outline" value={value} onValueChange={(next) => next && onChange(parseJobDensity(next))} aria-label="Row density">
            <ToggleGroupItem value="comfortable" className="h-8 gap-1 px-2 text-xs" title="Comfortable rows">
                <Rows3Icon className="size-3.5" /><span className="hidden xl:inline">Comfortable</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="compact" className="h-8 gap-1 px-2 text-xs" title="Compact rows">
                <Rows4Icon className="size-3.5" /><span className="hidden xl:inline">Compact</span>
            </ToggleGroupItem>
        </ToggleGroup>
    );
}
