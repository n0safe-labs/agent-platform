ALTER TABLE "agent_jobs" ADD COLUMN "target" jsonb;--> statement-breakpoint
CREATE TABLE "agent_environments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'staging' NOT NULL,
	"base_url" text NOT NULL,
	"api_url" text,
	"notes" text DEFAULT '' NOT NULL,
	"allow_writes" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"source" text DEFAULT 'user' NOT NULL,
	"source_job_id" uuid,
	"last_verified_at" timestamp,
	"last_result" text DEFAULT 'unknown' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_environments_scope_name_unique" UNIQUE("scope","name")
);--> statement-breakpoint
CREATE INDEX "agent_environments_scope_idx" ON "agent_environments" ("scope");--> statement-breakpoint
CREATE TABLE "agent_environment_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"job_id" uuid,
	"need" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_by" text,
	"resolved_environment_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp
);--> statement-breakpoint
CREATE INDEX "agent_environment_requests_status_idx" ON "agent_environment_requests" ("status");--> statement-breakpoint
CREATE TABLE "agent_test_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"environment_name" text DEFAULT '' NOT NULL,
	"environment_id" uuid,
	"summary" text DEFAULT '' NOT NULL,
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"passed" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "agent_test_runs_job_idx" ON "agent_test_runs" ("job_id");--> statement-breakpoint
CREATE INDEX "agent_test_runs_created_idx" ON "agent_test_runs" ("created_at");
