ALTER TABLE "agent_repository_configs" ADD COLUMN "autonomy" text DEFAULT 'interactive' NOT NULL;--> statement-breakpoint
CREATE TABLE "agent_scoped_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"level" text NOT NULL,
	"source_plugin" text,
	"pattern" text DEFAULT '*' NOT NULL,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
