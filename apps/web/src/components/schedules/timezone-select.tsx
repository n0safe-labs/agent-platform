import { useMemo, useState } from 'react';
import { CheckIcon, ChevronsUpDownIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@n0safe-labs/ui/components/shadcn/command';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { Field } from '@/components/app/kit';
import { COMMON_TIMEZONES, allTimezones, browserTimezone } from '@/lib/schedules';

/** A searchable list of timezones: the browser's own and a short list of common ones first. */
export function TimezoneSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
    const [open, setOpen] = useState(false);
    const zones = useMemo(() => {
        const mine = browserTimezone();
        const top = [...new Set([mine, ...COMMON_TIMEZONES])];
        const all = allTimezones();
        return { top, rest: all.filter((zone) => !top.includes(zone)), mine };
    }, []);
    const pick = (zone: string) => {
        onChange(zone);
        setOpen(false);
    };
    const item = (zone: string) => (
        <CommandItem key={zone} value={zone} onSelect={() => pick(zone)}>
            <CheckIcon className={value === zone ? 'opacity-100' : 'opacity-0'} />
            {zone}
            {zone === zones.mine ? <span className="ml-auto text-xs text-muted-foreground">this device</span> : null}
        </CommandItem>
    );
    return (
        <Field label="Timezone" hint="Times above are in this zone, and follow its daylight saving.">
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger asChild>
                    <Button type="button" variant="outline" role="combobox" aria-expanded={open} className="w-full justify-between font-normal">
                        <span className="truncate">{value}</span>
                        <ChevronsUpDownIcon className="opacity-50" />
                    </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[min(22rem,calc(100vw-2rem))] p-0" align="start">
                    <Command>
                        <CommandInput placeholder="Search a timezone…" />
                        <CommandList>
                            <CommandEmpty>No timezone matches.</CommandEmpty>
                            <CommandGroup heading="Common">{zones.top.map(item)}</CommandGroup>
                            <CommandGroup heading="All">{zones.rest.map(item)}</CommandGroup>
                        </CommandList>
                    </Command>
                </PopoverContent>
            </Popover>
        </Field>
    );
}
