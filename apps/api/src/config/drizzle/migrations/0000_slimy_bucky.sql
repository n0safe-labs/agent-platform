CREATE TYPE "public"."agent_job_cleanup_state" AS ENUM('pending', 'in_progress', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."agent_job_event_level" AS ENUM('debug', 'info', 'warn', 'error');--> statement-breakpoint
CREATE TYPE "public"."agent_job_state" AS ENUM('QUEUED', 'SCHEDULING', 'PROVISIONING', 'STARTING', 'RUNNING', 'WAITING_FOR_INPUT', 'VALIDATING', 'PUBLISHING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'CLEANING_UP');--> statement-breakpoint
CREATE TYPE "public"."agent_job_trigger" AS ENUM('issue_label', 'issue_opened', 'issue_comment', 'manual', 'retry');--> statement-breakpoint
CREATE TABLE "agent_job_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"type" text NOT NULL,
	"level" "agent_job_event_level" DEFAULT 'info' NOT NULL,
	"message" text,
	"payload" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_job_events_job_id_seq_unique" UNIQUE("job_id","seq")
);
--> statement-breakpoint
CREATE TABLE "agent_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"idempotency_key" text NOT NULL,
	"trigger" "agent_job_trigger" NOT NULL,
	"trigger_actor" text,
	"state" "agent_job_state" DEFAULT 'QUEUED' NOT NULL,
	"owner_id" text,
	"repository_full_name" text NOT NULL,
	"repository_id" integer,
	"issue_number" integer NOT NULL,
	"issue_title" text,
	"issue_url" text,
	"base_ref" text,
	"base_sha" text,
	"prompt" text,
	"worker_runtime" text,
	"worker_id" text,
	"agent_host_url" text,
	"agent_provider" text,
	"agent_model" text,
	"session_uri" text,
	"chat_uri" text,
	"event_seq" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"next_attempt_at" timestamp,
	"timeout_seconds" integer DEFAULT 900 NOT NULL,
	"last_heartbeat_at" timestamp,
	"failure_kind" text,
	"failure_message" text,
	"validation" jsonb,
	"artifact_path" text,
	"branch_name" text,
	"pull_request_url" text,
	"result_summary" text,
	"cleanup_state" "agent_job_cleanup_state" DEFAULT 'pending' NOT NULL,
	"cleanup_attempts" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_jobs_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "agent_repository_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repository_full_name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"base_branch" text DEFAULT 'main' NOT NULL,
	"trigger_label" text DEFAULT 'agent-ready' NOT NULL,
	"trigger_on_issue_opened" boolean DEFAULT false NOT NULL,
	"comment_command" text DEFAULT '/agent run' NOT NULL,
	"allowed_actors" jsonb DEFAULT '[]'::jsonb,
	"agent_provider" text DEFAULT 'copilot' NOT NULL,
	"agent_image" text,
	"network_name" text,
	"worker_cpus" text DEFAULT '1' NOT NULL,
	"worker_memory_mb" integer DEFAULT 2048 NOT NULL,
	"worker_pids_limit" integer DEFAULT 512 NOT NULL,
	"job_timeout_seconds" integer DEFAULT 900 NOT NULL,
	"max_concurrent_jobs" integer DEFAULT 1 NOT NULL,
	"publish_draft_pr" boolean DEFAULT true NOT NULL,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_repository_configs_repository_full_name_unique" UNIQUE("repository_full_name")
);
--> statement-breakpoint
CREATE TABLE "agent_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"action" text,
	"repository_full_name" text,
	"job_id" uuid,
	"received_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_webhook_deliveries_delivery_id_unique" UNIQUE("delivery_id")
);
--> statement-breakpoint
ALTER TABLE "agent_job_events" ADD CONSTRAINT "agent_job_events_job_id_agent_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."agent_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_webhook_deliveries" ADD CONSTRAINT "agent_webhook_deliveries_job_id_agent_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."agent_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_job_events_job_seq_idx" ON "agent_job_events" USING btree ("job_id","seq");--> statement-breakpoint
CREATE INDEX "agent_jobs_state_created_idx" ON "agent_jobs" USING btree ("state","created_at");--> statement-breakpoint
CREATE INDEX "agent_jobs_repository_idx" ON "agent_jobs" USING btree ("repository_full_name","created_at");--> statement-breakpoint
CREATE INDEX "agent_jobs_issue_idx" ON "agent_jobs" USING btree ("repository_full_name","issue_number");--> statement-breakpoint
CREATE INDEX "agent_repository_configs_enabled_idx" ON "agent_repository_configs" USING btree ("enabled");--> statement-breakpoint
CREATE INDEX "agent_webhook_deliveries_received_idx" ON "agent_webhook_deliveries" USING btree ("received_at");