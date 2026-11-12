ALTER TABLE "agent_repository_configs" ADD COLUMN "monthly_job_limit" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "allowed_providers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "allowed_models" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "allowed_paths" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "blocked_paths" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "follow_replies" boolean DEFAULT false NOT NULL;