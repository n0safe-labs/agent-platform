ALTER TABLE "agent_webhook_deliveries" ADD COLUMN "source_plugin" text DEFAULT 'github' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_webhook_deliveries" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "agent_webhook_deliveries" ADD COLUMN "reason" text;--> statement-breakpoint
CREATE INDEX "agent_webhook_deliveries_source_idx" ON "agent_webhook_deliveries" USING btree ("source_plugin","received_at");