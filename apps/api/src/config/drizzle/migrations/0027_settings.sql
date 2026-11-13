CREATE TABLE "agent_platform_settings" (
	"key" text NOT NULL,
	"scope" text DEFAULT 'global' NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_platform_settings_key_scope_pk" PRIMARY KEY("key","scope")
);--> statement-breakpoint
CREATE TABLE "agent_settings_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"scope" text NOT NULL,
	"old" jsonb,
	"new" jsonb,
	"actor" text NOT NULL,
	"at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "agent_settings_audit_at_idx" ON "agent_settings_audit" USING btree ("at");
