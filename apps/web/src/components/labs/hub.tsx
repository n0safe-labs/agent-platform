import type { ReactNode } from 'react';
import { Link, useRouter } from '@tanstack/react-router';
import { ArrowUpRightIcon, BadgeCheckIcon, FileTextIcon, FlaskConicalIcon, GaugeIcon, HistoryIcon, LayersIcon, RocketIcon, ScaleIcon, ShieldCheckIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Notice, PageHeader, StatusBadge } from '@/components/app/kit';
import { LAB_CONSOLES, isInstalled } from './consoles';

const ICONS: Record<string, ReactNode> = {
    'releases-center': <RocketIcon />,
    capacity: <GaugeIcon />,
    governance: <ScaleIcon />,
    safety: <ShieldCheckIcon />,
    quality: <BadgeCheckIcon />,
    'time-travel': <HistoryIcon />,
    'agent-docs': <FileTextIcon />,
    playbooks: <LayersIcon />,
};

/**
 * The Labs hub: one card per operational console. Consoles this build does not register yet keep their
 * link (cast below, because the router only types installed paths) and say so instead of pretending to work.
 */
export function LabsHub() {
    const router = useRouter();
    const installed = LAB_CONSOLES.filter((console) => isInstalled(console.path, router.routesByPath)).length;

    return (
        <div>
            <PageHeader
                title="Labs"
                description="Operational consoles for running agents at scale. Each card says what the console is for and whether this build has it."
            />

            <div className="grid gap-6">
                <Notice tone={installed === LAB_CONSOLES.length ? 'ok' : 'info'} title={`${installed} of ${LAB_CONSOLES.length} consoles installed`}>
                    {installed === LAB_CONSOLES.length
                        ? 'Every console is available in this build.'
                        : 'The others are announced here and start working as soon as their page ships. Their links are kept ready.'}
                </Notice>

                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {LAB_CONSOLES.map((console) => {
                        const ready = isInstalled(console.path, router.routesByPath);
                        return (
                            <Card key={console.id} className="flex flex-col">
                                <CardHeader>
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex items-center gap-2">
                                            <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground [&_svg]:size-4" aria-hidden="true">
                                                {ICONS[console.id] ?? <FlaskConicalIcon />}
                                            </span>
                                            <CardTitle className="text-base">{console.title}</CardTitle>
                                        </div>
                                        <StatusBadge tone={ready ? 'ok' : 'plain'}>{ready ? 'Available' : 'Not installed'}</StatusBadge>
                                    </div>
                                    <CardDescription>{console.purpose}</CardDescription>
                                </CardHeader>
                                <CardContent className="mt-auto">
                                    <code className="text-xs text-muted-foreground">{console.path}</code>
                                    {ready ? null : (
                                        <p className="mt-2 text-xs text-muted-foreground">
                                            Not installed in this build. The link is kept so it works as soon as the console ships; until then it opens the not-found page.
                                        </p>
                                    )}
                                </CardContent>
                                <CardFooter>
                                    <Button size="sm" variant={ready ? 'default' : 'outline'} asChild>
                                        {/* The router only types paths it registers; Labs links ahead of that on purpose. */}
                                        <Link to={console.path as never}>
                                            {ready ? 'Open console' : 'Open anyway'}
                                            <ArrowUpRightIcon />
                                        </Link>
                                    </Button>
                                </CardFooter>
                            </Card>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
