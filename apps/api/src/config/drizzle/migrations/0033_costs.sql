CREATE TABLE "agent_job_costs" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"provider" text DEFAULT '' NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"cached_tokens" bigint DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6),
	"priced" boolean DEFAULT false NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_budget_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"month" text NOT NULL,
	"level" integer NOT NULL,
	"at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_budget_alerts_once" UNIQUE("scope","month","level")
);
--> statement-breakpoint
CREATE INDEX "agent_job_costs_scope_idx" ON "agent_job_costs" USING btree ("scope","updated_at");--> statement-breakpoint
CREATE INDEX "agent_job_costs_updated_idx" ON "agent_job_costs" USING btree ("updated_at");
