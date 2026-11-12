CREATE TABLE "agent_project_policies" (
	"project_id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"owner" text NOT NULL,
	"url" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "trigger_comment_id" bigint;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "policy_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "agent_model" text;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "allow_mention" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "allow_label" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "allow_assignment" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "target_kinds" jsonb DEFAULT '["issue","pull_request"]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "require_labels" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "block_labels" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "follow_up" text DEFAULT 'status' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "daily_job_limit" integer DEFAULT 0 NOT NULL;