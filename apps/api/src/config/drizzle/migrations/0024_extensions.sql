CREATE TABLE "agent_extension_settings" (
	"plugin_id" text PRIMARY KEY NOT NULL,
	"granted" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"roles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"projects" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"all_projects" boolean DEFAULT false NOT NULL,
	"disabled_tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "agent_extension_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plugin_id" text NOT NULL,
	"tool" text NOT NULL,
	"job_id" uuid,
	"ok" boolean NOT NULL,
	"ms" integer DEFAULT 0 NOT NULL,
	"error" text,
	"at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "agent_extension_calls_at_idx" ON "agent_extension_calls" ("at");--> statement-breakpoint
CREATE TABLE "agent_feature_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"day" date NOT NULL,
	"feature" text NOT NULL,
	"project" text DEFAULT '' NOT NULL,
	"job_id" uuid,
	"job_key" text DEFAULT '' NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "agent_feature_usage_unique" UNIQUE("day","feature","project","job_key")
);--> statement-breakpoint
CREATE INDEX "agent_feature_usage_day_idx" ON "agent_feature_usage" ("day");
