DROP INDEX "agent_access_requests_github_id_idx";--> statement-breakpoint
DROP INDEX "agent_users_login_idx";--> statement-breakpoint
DROP INDEX "agent_users_github_id_idx";--> statement-breakpoint
ALTER TABLE "agent_access_requests" ADD COLUMN "auth_plugin" text DEFAULT 'github' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_users" ADD COLUMN "auth_plugin" text DEFAULT 'github' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_access_requests_github_id_idx" ON "agent_access_requests" USING btree ("auth_plugin","github_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_users_login_idx" ON "agent_users" USING btree ("auth_plugin","login");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_users_github_id_idx" ON "agent_users" USING btree ("auth_plugin","github_id");