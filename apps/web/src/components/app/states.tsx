import type { ReactNode } from 'react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Notice } from '@/components/app/kit';

/** The one loading placeholder for a page body: the same shape everywhere. */
export function PageLoading({ rows = 3 }: { rows?: number }) {
    return (
        <div className="grid gap-3" role="status" aria-label="Loading">
            {Array.from({ length: rows }, (_, index) => <Skeleton key={index} className="h-24" />)}
        </div>
    );
}

/** The one failure state: what failed, the server's words, and a way to try again. */
export function PageError({ title, error, onRetry }: { title: string; error: { message: string }; onRetry?: () => void }) {
    return (
        <Notice tone="err" title={title}>
            <span className="block">{error.message}</span>
            {onRetry ? <Button size="sm" variant="outline" className="mt-2" onClick={onRetry}>Retry</Button> : null}
        </Notice>
    );
}

/** A page only administrators may use, said once and the same way. */
export function AdminOnly({ children }: { children: ReactNode }) {
    return <Notice tone="warn" title="Administrators only">{children}</Notice>;
}
