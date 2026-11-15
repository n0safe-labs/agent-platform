ALTER TABLE "agent_jobs" ADD COLUMN "origin_conversation_id" uuid;--> statement-breakpoint
CREATE INDEX "agent_jobs_assistant_conversation_idx" ON "agent_jobs" USING btree ("origin_conversation_id","created_at");
