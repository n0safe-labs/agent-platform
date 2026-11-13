ALTER TABLE "agent_assistant_messages" ADD COLUMN "suggestions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_assistant_messages" ADD COLUMN "feedback" text;--> statement-breakpoint
ALTER TABLE "agent_assistant_conversations" ADD COLUMN "pinned" boolean DEFAULT false NOT NULL;
