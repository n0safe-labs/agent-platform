import { Link, createRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { routeTree } from './routeTree.gen';

/** A render error must offer a way out instead of a blank page. */
function RouteError({ error, reset }: ErrorComponentProps) {
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unexpected error.';
    return (
        <Card className="mx-auto mt-10 max-w-lg">
            <CardHeader>
                <CardTitle>Something broke on this page</CardTitle>
                <CardDescription>{message}</CardDescription>
            </CardHeader>
            <CardFooter className="gap-2">
                <Button onClick={reset}>Try again</Button>
                <Button variant="outline" asChild>
                    <Link to="/">Back to jobs</Link>
                </Button>
            </CardFooter>
        </Card>
    );
}

export function getRouter() {
    return createRouter({
        routeTree,
        scrollRestoration: true,
        defaultPreload: 'intent',
        defaultErrorComponent: RouteError,
        defaultNotFoundComponent: () => (
            <Card className="mx-auto mt-10 max-w-lg">
                <CardHeader>
                    <CardTitle>Page not found</CardTitle>
                </CardHeader>
                <CardFooter>
                    <Button variant="outline" asChild>
                        <Link to="/">Back to jobs</Link>
                    </Button>
                </CardFooter>
            </Card>
        ),
    });
}

declare module '@tanstack/react-router' {
    interface Register {
        router: ReturnType<typeof getRouter>;
    }
}
