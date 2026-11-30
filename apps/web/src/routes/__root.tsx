import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { HeadContent, Link, Navigate, Outlet, Scripts, createRootRoute, useLocation } from '@tanstack/react-router';
import { ClipboardCheckIcon, PuzzleIcon, InboxIcon, LayoutDashboardIcon, LogOutIcon, MessageSquareIcon, SearchIcon, SlidersHorizontalIcon, SparklesIcon } from 'lucide-react';
import { BackgroundDock } from '@/components/app/background-dock';
import { CommandPalette, openCommandPalette } from '@/components/app/command-palette';
import { Notice, Spinner, UserAvatar } from '@/components/app/kit';
import { JobWatcher } from '@/components/job/job-watcher';
import { SectionTabs } from '@/components/app/section-tabs';
import { isActive, navSections, settingsTabs, tabsFor } from '@/lib/nav';
import type { IconName } from '@/lib/nav';
import { AssistantPanel } from '@/components/assistant/panel';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Label } from '@n0safe-labs/ui/components/shadcn/label';
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, SidebarTrigger, useSidebar } from '@n0safe-labs/ui/components/shadcn/sidebar';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@n0safe-labs/ui/components/shadcn/tooltip';
import { logout, orpc, startSetup, invalidateRouters, coalesce } from '@/lib/api';
import { AUTH_STATUS_KEY, useAuth } from '@/lib/auth';
import { useEventStream } from '@/lib/sse';
import { ThemeProvider } from '@/lib/theme';
import '../styles.css';

export const Route = createRootRoute({
    head: () => ({
        meta: [
            { charSet: 'utf-8' },
            { name: 'viewport', content: 'width=device-width, initial-scale=1' },
            { title: 'Agent Platform' },
            { name: 'description', content: 'Self-hosted coding-agent orchestration: durable jobs, isolated workers, a full session record and draft pull requests.' },
            { name: 'theme-color', content: '#0a0a0a' },
        ],
        links: [
            {
                rel: 'icon',
                href: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%237c8cff'/%3E%3Cpath d='M16 7l2.2 6.1L24 16l-5.8 2.9L16 25l-2.2-6.1L8 16l5.8-2.9z' fill='white'/%3E%3C/svg%3E",
            },
        ],
    }),
    component: RootComponent,
});

function RootComponent() {
    const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 0, retry: false } } }));
    return (
        <ThemeProvider>
            <QueryClientProvider client={queryClient}>
                <TooltipProvider>
                    <RootDocument>
                        <Outlet />
                    </RootDocument>
                    <Toaster richColors closeButton />
                </TooltipProvider>
            </QueryClientProvider>
        </ThemeProvider>
    );
}

/** Which cached views a platform change makes stale. Event driven: nobody presses "sync". */
const TOPIC_VIEWS: Record<string, string[]> = {
    directory: ['codeHost', 'agentJobs'],
    bot: ['codeHost', 'agentJobs'],
    plugins: ['plugins', 'codeHost', 'agentJobs'],
    policies: ['policies', 'agentJobs', 'projects', 'bindings', 'links'],
    access: ['auth', 'projects'],
};

/** Dashboard-wide SSE: job events and platform changes (installations, bot, plugins, policies, access) refresh what is on screen. */
function LiveUpdates() {
    const queryClient = useQueryClient();
    // Token-level events arrive in bursts: coalesce them so one job does not cause hundreds of refetches.
    useEventStream('/agent-events/stream', coalesce(() => void invalidateRouters(queryClient, 'agentJobs')), []);
    useEventStream(
        '/platform-events/stream',
        (event) => {
            const views = TOPIC_VIEWS[String(event.topic)] ?? [];
            if (views.length) void invalidateRouters(queryClient, ...views);
        },
        [],
        'platform-event',
    );
    return null;
}

const DENIED_MESSAGES: Record<string, string> = {
    'not-allowed': 'This account is not allowed in yet. Your request was sent to the administrators.',
    disabled: 'This account has been disabled.',
    'github-id-mismatch': 'That login is already bound to a different account.',
};

function LoginScreen({ loginUrl, needsSetup, providers }: { loginUrl: string; needsSetup: boolean; providers: Array<{ id: string; name: string }> }) {
    const queryClient = useQueryClient();
    const [notice, setNotice] = useState<{ tone: 'warn' | 'err' | 'ok'; text: string } | null>(null);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);

    // The platform sends the browser back here with ?auth=denied|error|no_app (or ?github=connected|error after the bot is created).
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const auth = params.get('auth');
        if (auth === 'denied') setNotice({ tone: 'warn', text: DENIED_MESSAGES[params.get('reason') ?? ''] ?? 'Sign-in was refused.' });
        else if (auth === 'error') setNotice({ tone: 'err', text: params.get('message') ?? 'Sign-in failed. Please try again.' });
        else if (auth === 'no_app') setNotice({ tone: 'warn', text: 'No bot is registered yet; finish the first-run setup.' });
        else if (params.get('github') === 'connected') setNotice({ tone: 'ok', text: 'Your bot was created. Sign in with the same GitHub account to continue: it becomes the first administrator.' });
        else if (params.get('github') === 'error') setNotice({ tone: 'err', text: params.get('message') ?? 'GitHub could not create the bot. Please try again.' });
        if (auth || params.get('github')) window.history.replaceState(null, '', window.location.pathname);
    }, []);

    return (
        <div className="relative flex min-h-svh items-center justify-center p-6">
            <div className="absolute top-4 right-4">
                <ThemeToggle />
            </div>
            <Card className="w-full max-w-md">
                <CardHeader>
                    <div className="mb-2 flex items-center gap-2 font-semibold">
                        <span className="grid size-7 place-items-center rounded-md bg-primary text-primary-foreground" aria-hidden="true">
                            <SparklesIcon className="size-4" />
                        </span>
                        Agent Platform
                    </div>
                    <CardTitle className="text-xl">{needsSetup ? 'Welcome' : 'Sign in'}</CardTitle>
                    <CardDescription>
                        {needsSetup
                            ? 'First run: nobody can sign in until the bot exists. Enter the one-time setup code from the API log to create it.'
                            : providers.length > 1
                              ? 'Choose the platform your account is on. An administrator must have allowed it.'
                              : providers[0]
                                ? `Use the ${providers[0].name} account an administrator allowed.`
                                : 'Sign in with the account an administrator allowed.'}
                    </CardDescription>
                </CardHeader>
                {needsSetup ? (
                    <form
                        onSubmit={async (event) => {
                            event.preventDefault();
                            setBusy(true);
                            setNotice(null);
                            try {
                                await startSetup(code);
                                await queryClient.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
                            } catch (cause) {
                                setNotice({ tone: 'err', text: cause instanceof Error ? cause.message : 'Setup failed' });
                            } finally {
                                setBusy(false);
                            }
                        }}
                    >
                        <CardContent className="grid gap-4">
                            {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
                            <pre className="terminal">docker compose logs api | grep "Setup code"</pre>
                            <div className="grid gap-1.5">
                                <Label htmlFor="setup-code">Setup code</Label>
                                <Input id="setup-code" type="password" autoComplete="off" value={code} onChange={(event) => setCode(event.target.value)} required />
                            </div>
                        </CardContent>
                        <CardFooter className="mt-4">
                            <Button type="submit" size="lg" className="w-full" disabled={busy}>
                                {busy ? <Spinner /> : null}
                                Continue
                            </Button>
                        </CardFooter>
                    </form>
                ) : (
                    <>
                        <CardContent>{notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}</CardContent>
                        <CardFooter className="grid gap-2">
                            {(providers.length ? providers : [{ id: '', name: '' }]).map((provider, index) => (
                                <Button key={provider.id} size="lg" variant={index === 0 ? 'default' : 'outline'} className="w-full" asChild>
                                    <a href={`${loginUrl}?${provider.id ? `platform=${encodeURIComponent(provider.id)}&` : ''}returnTo=${encodeURIComponent(typeof window === 'undefined' ? '/' : window.location.pathname)}`}>
                                        {provider.name ? `Sign in with ${provider.name}` : 'Sign in'}
                                    </a>
                                </Button>
                            ))}
                        </CardFooter>
                    </>
                )}
            </Card>
        </div>
    );
}

const NAV_ICONS: Record<IconName, ReactNode> = {
    chat: <MessageSquareIcon />,
    jobs: <LayoutDashboardIcon />,
    inbox: <InboxIcon />,
    delivery: <ClipboardCheckIcon />,
    settings: <SlidersHorizontalIcon />,
};

/** One sidebar entry: the label stays short, the one-line description is the tooltip (also when the sidebar is collapsed). */
function NavItem({ to, icon, children, badge, description, active }: { to: string; icon: ReactNode; children: ReactNode; badge?: number; description?: string; active?: boolean }) {
    const location = useLocation();
    const { setOpenMobile } = useSidebar();
    const current = active ?? (to === '/' ? location.pathname === '/' || location.pathname.startsWith('/jobs') : location.pathname.startsWith(to));
    const label = typeof children === 'string' ? children : undefined;
    return (
        <SidebarMenuItem>
            <SidebarMenuButton asChild isActive={current} tooltip={label ? { children: description ? <span className="grid gap-0.5"><strong>{label}</strong><span className="max-w-56 text-xs opacity-80">{description}</span></span> : label } : undefined}>
                {/* The drawer must close on navigation, or a phone stays stuck behind the sidebar. */}
                <Link to={to} title={description} onClick={() => setOpenMobile(false)}>
                    {icon}
                    <span>{children}</span>
                </Link>
            </SidebarMenuButton>
            {badge ? <SidebarMenuBadge>{badge}</SidebarMenuBadge> : null}
        </SidebarMenuItem>
    );
}

/** Everything below the document shell requires a session; the API enforces it, this only shapes the UI. */
function AuthGate({ children }: { children: ReactNode }) {
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const queryClient = useQueryClient();
    const location = useLocation();
    const { status, isLoading, error, refetch, isAdmin } = useAuth(mounted);
    const setupMode = status?.user?.kind === 'setup';

    const people = useQuery({
        ...orpc.auth.requestsList.queryOptions({ input: {} }),
        enabled: mounted && isAdmin && !setupMode,
        refetchInterval: 30_000,
    });
    const requests = useQuery({
        ...orpc.capabilities.overview.queryOptions({ input: {} }),
        enabled: mounted && isAdmin && !setupMode,
        refetchInterval: 30_000,
        select: (data) => data.requests.filter((request) => request.status === 'pending').length,
    });
    // Pages that granted extensions add to the menu; quiet when the feature is unavailable.
    const extensionPanels = useQuery({
        ...orpc.extensions.panels.queryOptions({ input: {} }),
        enabled: mounted && !setupMode && Boolean(status?.user?.kind === 'user' || status?.user?.kind === 'api-token'),
        refetchInterval: 60_000,
        select: (data) => data.panels.filter((panel) => panel.placement === 'nav'),
    });
    const approvals = useQuery({
        ...orpc.projects.listAccessRequests.queryOptions({ input: { status: 'pending' } }),
        enabled: mounted && isAdmin && !setupMode,
        refetchInterval: 30_000,
    });

    const inboxCount = (approvals.data?.requests.length ?? 0) + (requests.data ?? 0) + (people.data?.requests.length ?? 0) || undefined;
    const tabs = tabsFor(location.pathname, location.searchStr ?? '', isAdmin);
    const hub = settingsTabs(location.pathname, isAdmin);
    const counts = { approvals: approvals.data?.requests.length, requests: requests.data, people: people.data?.requests.length };

    if (!mounted || isLoading) {
        return (
            <div className="flex min-h-svh items-center justify-center">
                <div className="grid w-80 gap-3">
                    <Skeleton className="h-7" />
                    <Skeleton className="h-4 w-2/3" />
                </div>
            </div>
        );
    }
    if (error || !status) {
        return (
            <div className="flex min-h-svh items-center justify-center p-6">
                <Card className="w-full max-w-md">
                    <CardHeader>
                        <CardTitle>Cannot reach the API</CardTitle>
                        <CardDescription>{error?.message ?? 'No response.'}</CardDescription>
                    </CardHeader>
                    <CardFooter>
                        <Button onClick={refetch}>Retry</Button>
                    </CardFooter>
                </Card>
            </div>
        );
    }
    if (!status.authenticated || !status.user) return <LoginScreen loginUrl={status.loginUrl} needsSetup={status.needsSetup} providers={status.providers ?? (status.loginProvider ? [{ id: '', name: status.loginProvider }] : [])} />;

    const user = status.user;
    const full = !setupMode;
    return (
        <SidebarProvider>
            <a className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2" href="#main">
                Skip to content
            </a>
            <Sidebar collapsible="icon">
                <SidebarHeader>
                    <div className="flex items-center gap-2 px-2 py-1.5 font-semibold">
                        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground" aria-hidden="true">
                            <SparklesIcon className="size-4" />
                        </span>
                        <span className="truncate group-data-[collapsible=icon]:hidden">Agent Platform</span>
                        {full ? <Button variant="ghost" size="icon" className="ml-auto size-7 group-data-[collapsible=icon]:hidden" title="Quick open (Ctrl+P)" aria-label="Quick open" onClick={openCommandPalette}><SearchIcon /></Button> : null}
                    </div>
                </SidebarHeader>
                <SidebarContent>
                    {navSections({ isAdmin, setup: setupMode }).map((section) => (
                        <SidebarGroup key={section.title ?? 'main'}>
                            {section.title ? <SidebarGroupLabel>{section.title}</SidebarGroupLabel> : null}
                            <SidebarGroupContent>
                                <SidebarMenu>
                                    {section.items.map((item) => (
                                        <NavItem key={item.id} to={item.to} icon={NAV_ICONS[item.icon]} description={item.description} active={isActive(item, location.pathname)} badge={item.id === 'inbox' && isAdmin ? inboxCount : undefined}>
                                            {item.label}
                                        </NavItem>
                                    ))}
                                </SidebarMenu>
                            </SidebarGroupContent>
                        </SidebarGroup>
                    ))}
                    {full && extensionPanels.data?.length ? (
                        <SidebarGroup>
                            <SidebarGroupLabel>Extension pages</SidebarGroupLabel>
                            <SidebarGroupContent>
                                <SidebarMenu>
                                    {extensionPanels.data.map((panel) => (
                                        <NavItem key={`${panel.extensionId}:${panel.id}`} to={`/x/${encodeURIComponent(panel.extensionId)}/${encodeURIComponent(panel.id)}`} icon={<PuzzleIcon />} description={`A page added by the ${panel.extensionId} extension.`}>{panel.title}</NavItem>
                                    ))}
                                </SidebarMenu>
                            </SidebarGroupContent>
                        </SidebarGroup>
                    ) : null}
                </SidebarContent>
                <SidebarFooter>
                    <div className="group-data-[collapsible=icon]:hidden">
                        <ThemeToggle />
                    </div>
                    <div className="flex items-center gap-2 rounded-md p-1.5">
                        <UserAvatar name={user.login} src={setupMode ? null : (user.avatarUrl ?? null)} className="size-8" />
                        <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
                            <div className="truncate text-sm font-medium">{setupMode ? 'Setup session' : user.login}</div>
                            <div className="truncate text-xs text-muted-foreground">{setupMode ? 'creating the bot' : user.role === 'admin' ? 'Administrator' : 'Viewer · read-only'}</div>
                        </div>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="group-data-[collapsible=icon]:hidden"
                            title={setupMode ? 'Cancel setup' : 'Sign out'}
                            aria-label={setupMode ? 'Cancel setup' : 'Sign out'}
                            onClick={async () => {
                                await logout();
                                queryClient.clear();
                                await queryClient.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
                            }}
                        >
                            <LogOutIcon />
                        </Button>
                    </div>
                </SidebarFooter>
                <SidebarRail />
            </Sidebar>
            <SidebarInset>
                <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4 md:hidden">
                    <SidebarTrigger />
                    <span className="font-semibold">Agent Platform</span>
                    {full ? <Button variant="ghost" size="icon" className="ml-auto size-8" title="Quick open (Ctrl+P)" aria-label="Quick open" onClick={openCommandPalette}><SearchIcon /></Button> : null}
                </header>
                <main className="mx-auto w-full max-w-7xl flex-1 p-4 md:p-8" id="main">
                    {setupMode ? (
                        <Notice tone="info" title="Setup mode" className="mb-6">
                            Create the bot below. When the platform sends you back, sign in with the same account: it becomes the first administrator.
                        </Notice>
                    ) : (
                        <LiveUpdates />
                    )}
                    {/* In setup mode only the Platforms page may render: other pages would fire requests the setup session cannot make. */}
                    {setupMode && location.pathname !== '/bot' ? (
                        <Navigate to="/bot" />
                    ) : (
                        <>
                            {hub && !setupMode ? <SectionTabs resolved={hub} counts={counts} /> : null}
                            {tabs && !setupMode ? <SectionTabs resolved={tabs} counts={counts} /> : null}
                            {children}
                        </>
                    )}
                </main>
            </SidebarInset>
            {full ? <><AssistantPanel /><CommandPalette /><JobWatcher /><BackgroundDock /></> : null}
        </SidebarProvider>
    );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
    return (
        <html lang="en" suppressHydrationWarning>
            <head>
                <HeadContent />
                {/* Deployment-provided URLs (the API origin), before any bundle reads them. */}
                <script src="/env.js" />
                {/* Resolve the theme before the first paint so a stored choice never flashes the other one. */}
                <script
                    dangerouslySetInnerHTML={{
                        __html: `(function(){try{var c=localStorage.getItem('ap-theme')||'system';var d=c==='dark'||(c==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);}catch(e){}})()`,
                    }}
                />
            </head>
            <body>
                <AuthGate>{children}</AuthGate>
                <Scripts />
            </body>
        </html>
    );
}
