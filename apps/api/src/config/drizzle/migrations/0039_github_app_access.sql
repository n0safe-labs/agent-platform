ALTER TABLE "agent_github_apps" ADD COLUMN "permissions" jsonb;--> statement-breakpoint
ALTER TABLE "agent_github_apps" ADD COLUMN "events" jsonb;--> statement-breakpoint
ALTER TABLE "agent_github_apps" ADD COLUMN "features" jsonb DEFAULT '[]'::jsonb;