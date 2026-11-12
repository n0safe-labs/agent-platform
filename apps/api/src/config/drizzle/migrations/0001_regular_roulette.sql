ALTER TYPE "public"."agent_job_trigger" ADD VALUE 'mention';--> statement-breakpoint
ALTER TYPE "public"."agent_job_trigger" ADD VALUE 'pull_request';--> statement-breakpoint
ALTER TYPE "public"."agent_job_trigger" ADD VALUE 'sub_agent';--> statement-breakpoint
CREATE TABLE "agent_github_apps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"app_id" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"owner_login" text,
	"html_url" text,
	"client_id" text,
	"private_key_enc" text NOT NULL,
	"webhook_secret_enc" text NOT NULL,
	"client_secret_enc" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_github_apps_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "agent_github_installations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"app_id" text NOT NULL,
	"installation_id" integer NOT NULL,
	"account_login" text NOT NULL,
	"account_type" text,
	"repository_selection" text,
	"suspended" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_github_installations_installation_id_unique" UNIQUE("installation_id")
);
--> statement-breakpoint
CREATE TABLE "agent_github_repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" integer NOT NULL,
	"full_name" text NOT NULL,
	"private" boolean DEFAULT false NOT NULL,
	"default_branch" text,
	"permissions" jsonb,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_github_repositories_full_name_unique" UNIQUE("full_name")
);
--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "role" text DEFAULT 'issue_solver' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "target_type" text DEFAULT 'issue' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "parent_job_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "linked_refs" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "mentioned_handles" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "use_installation_id" integer;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "mention_handles" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "roles" jsonb DEFAULT '["issue_solver"]'::jsonb;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "scope_repositories" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "auto_review_pull_requests" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "create_issues" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "create_sub_agents" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "max_sub_agents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_github_apps_app_id_idx" ON "agent_github_apps" USING btree ("app_id");--> statement-breakpoint
CREATE INDEX "agent_github_installations_account_idx" ON "agent_github_installations" USING btree ("account_login");--> statement-breakpoint
CREATE INDEX "agent_github_repositories_installation_idx" ON "agent_github_repositories" USING btree ("installation_id");