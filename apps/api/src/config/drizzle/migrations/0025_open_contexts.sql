ALTER TABLE "agent_environments" ADD COLUMN "endpoints" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_environments" ADD COLUMN "facts" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_environments" ADD COLUMN "applies_to" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_environments" ADD COLUMN "protected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE "agent_environment_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text,
	"title" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "agent_environment_links_environment_idx" ON "agent_environment_links" ("environment_id");
