import type { ComponentProps, ReactNode } from 'react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@n0safe-labs/ui/components/shadcn/tooltip';
import { cn } from '@/lib/utils';

/** A tooltip around one trigger element (the page already has a TooltipProvider in the root). */
export function Tip({ label, children }: { label: ReactNode; children: ReactNode }) {
    return (
        <Tooltip>
            <TooltipTrigger asChild>{children}</TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}

/** A toolbar button: icon always, label from the `xl` breakpoint up; the label is always the accessible name. */
export function ActionButton({ icon, label, className, variant = 'outline', ...props }: Omit<ComponentProps<typeof Button>, 'children'> & { icon: ReactNode; label: string }) {
    return (
        <Button variant={variant} size="sm" aria-label={label} className={cn('shrink-0', className)} {...props}>
            {icon}
            <span className="hidden xl:inline">{label}</span>
        </Button>
    );
}
