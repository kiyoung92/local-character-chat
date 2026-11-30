CREATE TABLE "idempotency_keys" (
	"owner_id" uuid NOT NULL,
	"key" text NOT NULL,
	"session_id" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"user_message_id" uuid NOT NULL,
	"assistant_message_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_pk" PRIMARY KEY("owner_id","key"),
	CONSTRAINT "idempotency_keys_key_check" CHECK (char_length("idempotency_keys"."key") BETWEEN 8 AND 128),
	CONSTRAINT "idempotency_keys_request_hash_check" CHECK ("idempotency_keys"."request_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "error_code" text;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_session_id_chat_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idempotency_keys_session_id_idx" ON "idempotency_keys" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "messages_streaming_idx" ON "messages" USING btree ("id") WHERE "messages"."status" = 'streaming';--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_finish_reason_check" CHECK ("messages"."finish_reason" IN ('stop', 'length'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_finish_reason_status_check" CHECK ("messages"."finish_reason" IS NULL OR "messages"."status" = 'complete');--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_error_code_check" CHECK ("messages"."error_code" IN ('ollama_unavailable', 'model_not_installed', 'timeout', 'interrupted', 'internal'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_error_code_status_check" CHECK ("messages"."error_code" IS NULL OR "messages"."status" = 'failed');