CREATE TABLE "agent_access_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"github_id" bigint NOT NULL,
	"login" text NOT NULL,
	"name" text,
	"avatar_url" text,
	"attempts" integer DEFAULT 1 NOT NULL,
	"first_requested_at" timestamp DEFAULT now() NOT NULL,
	"last_requested_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_github_apps" ADD COLUMN "assignee_login" text;--> statement-breakpoint
ALTER TABLE "agent_github_apps" ADD COLUMN "assignee_github_id" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_access_requests_github_id_idx" ON "agent_access_requests" USING btree ("github_id");