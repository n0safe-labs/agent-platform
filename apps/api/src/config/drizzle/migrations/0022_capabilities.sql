CREATE TABLE "agent_capability_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"duration" text,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"decided_at" timestamp
);--> statement-breakpoint
CREATE INDEX "agent_capability_requests_job_idx" ON "agent_capability_requests" ("job_id");--> statement-breakpoint
CREATE INDEX "agent_capability_requests_status_idx" ON "agent_capability_requests" ("status");--> statement-breakpoint
CREATE TABLE "agent_capability_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"job_id" uuid,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"granted_by" text NOT NULL,
	"request_id" uuid,
	"expires_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "agent_capability_grants_scope_idx" ON "agent_capability_grants" ("scope");--> statement-breakpoint
CREATE INDEX "agent_capability_grants_job_idx" ON "agent_capability_grants" ("job_id");
