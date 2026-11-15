CREATE TABLE "agent_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"scope" text,
	"repository" text,
	"cron" text NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"mode" text NOT NULL,
	"target" jsonb NOT NULL,
	"instruction" text,
	"environment" text,
	"playbook_id" uuid,
	"variables" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"overlap" text DEFAULT 'skip' NOT NULL,
	"next_run_at" timestamp,
	"last_run_at" timestamp,
	"last_job_id" uuid,
	"last_status" text,
	"run_count" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_schedule_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid NOT NULL,
	"job_id" uuid,
	"at" timestamp DEFAULT now() NOT NULL,
	"status" text NOT NULL,
	"message" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agent_schedules_next_run_idx" ON "agent_schedules" USING btree ("next_run_at");--> statement-breakpoint
CREATE INDEX "agent_schedule_runs_schedule_idx" ON "agent_schedule_runs" USING btree ("schedule_id","at");
