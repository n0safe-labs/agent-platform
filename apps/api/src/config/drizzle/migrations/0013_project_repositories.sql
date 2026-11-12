CREATE TABLE "agent_repo_access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"source_plugin" text NOT NULL,
	"source_scope" text NOT NULL,
	"code_plugin" text NOT NULL,
	"repository" text NOT NULL,
	"access" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"remember" boolean DEFAULT false NOT NULL,
	"decided_by" text,
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_scope_repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_plugin" text NOT NULL,
	"source_scope" text NOT NULL,
	"code_plugin" text NOT NULL,
	"repository" text NOT NULL,
	"access" text DEFAULT 'read' NOT NULL,
	"purpose" text DEFAULT '' NOT NULL,
	"base_branch" text,
	"updated_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_scope_repositories_unique" UNIQUE("source_plugin","source_scope","code_plugin","repository")
);
--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "instructions" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repository_configs" ADD COLUMN "allow_access_requests" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_repo_access_requests" ADD CONSTRAINT "agent_repo_access_requests_job_id_agent_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."agent_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_repo_access_requests_job_idx" ON "agent_repo_access_requests" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "agent_repo_access_requests_status_idx" ON "agent_repo_access_requests" USING btree ("status");