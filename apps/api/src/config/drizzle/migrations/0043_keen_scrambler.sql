CREATE TABLE "agent_knowledge_sync_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_memories" ADD COLUMN "promoted_doc_id" uuid;--> statement-breakpoint
CREATE INDEX "agent_knowledge_sync_events_source_at_idx" ON "agent_knowledge_sync_events" USING btree ("source_id","at");