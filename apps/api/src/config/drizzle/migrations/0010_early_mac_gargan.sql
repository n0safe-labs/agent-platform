CREATE TABLE "agent_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_plugin" text NOT NULL,
	"source_scope" text NOT NULL,
	"code_plugin" text NOT NULL,
	"code_repository" text NOT NULL,
	"base_branch" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_bindings_scope_unique" UNIQUE("source_plugin","source_scope")
);
--> statement-breakpoint
CREATE TABLE "agent_provider_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"source_plugin" text,
	"scope_pattern" text,
	"code_plugin" text,
	"repository_pattern" text,
	"roles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"kinds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"agent_provider" text NOT NULL,
	"agent_model" text,
	"updated_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_repository_configs" DROP CONSTRAINT "agent_repository_configs_repository_full_name_unique";--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "source_plugin" text DEFAULT 'github' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "source_scope" text;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD COLUMN "code_plugin" text DEFAULT 'github' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "source_plugin" text DEFAULT 'github' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD CONSTRAINT "agent_repository_configs_scope_unique" UNIQUE("source_plugin","repository_full_name");