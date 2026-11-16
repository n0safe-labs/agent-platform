import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { CopyField, Notice } from '@/components/app/kit';

/**
 * What an administrator must do on Slack's side. The command URL is the only public surface; a bad signature is a 401,
 * so finding the URL is not enough to start work.
 */
export function SlackSetupCard({ apiBaseUrl }: { apiBaseUrl: string }) {
    const url = `${apiBaseUrl.replace(/\/+$/, '')}/integrations/slack/commands`;
    return (
        <Card>
            <CardHeader>
                <CardTitle>Slack app</CardTitle>
                <CardDescription>One signed slash command starts a job in a linked project. Configure it on the Extensions page first (signing secret, bot token, work platform).</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <p className="text-sm text-muted-foreground">Slack app, Slash Commands, create `/agent` with this Request URL:</p>
                <CopyField value={url} />
                <div className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                    <div>`/agent job acme/app fix the flaky test` — a normal job</div>
                    <div>`/agent triage PROJ the login page is slow` — a triage</div>
                    <div>`/agent learn acme/app how auth works` — a read-only study</div>
                </div>
                <Notice tone="info" title="Verified, not trusted">
                    Every request is checked against the Slack signing secret and a five-minute timestamp before anything is parsed. A missing or stale signature is refused with 401.
                </Notice>
            </CardContent>
        </Card>
    );
}
