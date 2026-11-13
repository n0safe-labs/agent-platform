CREATE TABLE "agent_knowledge_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text DEFAULT 'global' NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"plugin" text,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"live" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'idle' NOT NULL,
	"error" text,
	"interval_hours" integer DEFAULT 24 NOT NULL,
	"last_sync_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "agent_knowledge_sources_scope_idx" ON "agent_knowledge_sources" ("scope");--> statement-breakpoint
CREATE TABLE "agent_knowledge_docs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"uri" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"body" text NOT NULL,
	"hash" text NOT NULL,
	"chars" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agent_knowledge_docs_source_uri_unique" UNIQUE("source_id","uri")
);--> statement-breakpoint
CREATE TABLE "agent_knowledge_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"ord" integer NOT NULL,
	"text" text NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "agent_knowledge_chunks_source_idx" ON "agent_knowledge_chunks" ("source_id");--> statement-breakpoint
CREATE INDEX "agent_knowledge_chunks_doc_idx" ON "agent_knowledge_chunks" ("doc_id");
