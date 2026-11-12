ALTER TABLE "agent_repository_configs" ADD COLUMN "effort" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
CREATE TABLE "agent_memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"kind" text DEFAULT 'fact' NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"author" text DEFAULT 'agent' NOT NULL,
	"source_job_id" uuid,
	"pinned" boolean DEFAULT false NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "agent_memories_scope_idx" ON "agent_memories" ("scope");--> statement-breakpoint
CREATE TABLE "agent_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"code_plugin" text NOT NULL,
	"repository" text NOT NULL,
	"paths" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"intent" text DEFAULT '' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"released_at" timestamp,
	CONSTRAINT "agent_claims_job_repo_unique" UNIQUE("job_id","code_plugin","repository")
);--> statement-breakpoint
CREATE INDEX "agent_claims_active_idx" ON "agent_claims" ("released_at");--> statement-breakpoint
CREATE TABLE "agent_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_job_id" uuid,
	"to_job_id" uuid,
	"scope" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'note' NOT NULL,
	"body" text NOT NULL,
	"source" text DEFAULT 'agent' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "agent_messages_to_idx" ON "agent_messages" ("to_job_id");--> statement-breakpoint
CREATE INDEX "agent_messages_scope_idx" ON "agent_messages" ("scope");--> statement-breakpoint
CREATE TABLE "agent_orchestrator_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp DEFAULT now() NOT NULL,
	"level" text DEFAULT 'info' NOT NULL,
	"kind" text NOT NULL,
	"message" text NOT NULL,
	"job_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"payload" jsonb
);--> statement-breakpoint
CREATE INDEX "agent_orchestrator_log_at_idx" ON "agent_orchestrator_log" ("at");--> statement-breakpoint
CREATE TABLE "agent_orchestrator_settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"mode" text DEFAULT 'advise' NOT NULL,
	"updated_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
