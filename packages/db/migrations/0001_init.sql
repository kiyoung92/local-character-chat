CREATE TABLE "blob_variants" (
	"blob_id" text NOT NULL,
	"variant" text NOT NULL,
	"variant_blob_id" text NOT NULL,
	CONSTRAINT "blob_variants_pk" PRIMARY KEY("blob_id","variant"),
	CONSTRAINT "blob_variants_variant_check" CHECK ("blob_variants"."variant" IN ('original', '512', '256')),
	CONSTRAINT "blob_variants_distinct_check" CHECK ("blob_variants"."blob_id" <> "blob_variants"."variant_blob_id")
);
--> statement-breakpoint
CREATE TABLE "blobs" (
	"id" text PRIMARY KEY NOT NULL,
	"mime" text NOT NULL,
	"byte_size" integer NOT NULL,
	"width" integer,
	"height" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blobs_id_sha256_check" CHECK ("blobs"."id" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "blobs_byte_size_check" CHECK ("blobs"."byte_size" > 0)
);
--> statement-breakpoint
CREATE TABLE "character_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"blob_id" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "character_assets_kind_check" CHECK ("character_assets"."kind" IN ('avatar', 'background', 'expression')),
	CONSTRAINT "character_assets_source_check" CHECK ("character_assets"."source" IN ('upload', 'generated', 'card_import'))
);
--> statement-breakpoint
CREATE TABLE "character_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"original_blob_id" text NOT NULL,
	"spec" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "character_imports_spec_check" CHECK ("character_imports"."spec" IN ('chara_card_v2', 'chara_card_v3'))
);
--> statement-breakpoint
CREATE TABLE "character_search" (
	"character_id" uuid PRIMARY KEY NOT NULL,
	"search_text" text NOT NULL,
	"embedding" vector(1024),
	"embed_model" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "character_tags" (
	"character_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "character_tags_pk" PRIMARY KEY("character_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "character_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"personality" text DEFAULT '' NOT NULL,
	"scenario" text DEFAULT '' NOT NULL,
	"greeting" text DEFAULT '' NOT NULL,
	"alternate_greetings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"example_dialogs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"system_prompt" text DEFAULT '' NOT NULL,
	"post_history_instructions" text DEFAULT '' NOT NULL,
	"creator_notes" jsonb,
	"lang" text NOT NULL,
	"prompt_hash" text NOT NULL,
	"source_card" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "character_versions_character_version_no_uq" UNIQUE("character_id","version_no"),
	CONSTRAINT "character_versions_version_no_check" CHECK ("character_versions"."version_no" > 0)
);
--> statement-breakpoint
CREATE TABLE "characters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"current_version_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "characters_visibility_check" CHECK ("characters"."visibility" IN ('private', 'public'))
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_owner_name_uq" UNIQUE("owner_id","name")
);
--> statement-breakpoint
CREATE TABLE "chat_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"character_version_id" uuid NOT NULL,
	"persona_id" uuid,
	"model_profile_id" text NOT NULL,
	"rerank_mode" text DEFAULT 'inherit' NOT NULL,
	"active_leaf_id" uuid,
	"summary_watermark_id" uuid,
	"title" text DEFAULT '' NOT NULL,
	"greeting_index" integer DEFAULT 0 NOT NULL,
	"last_active_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "chat_sessions_rerank_mode_check" CHECK ("chat_sessions"."rerank_mode" IN ('inherit', 'on', 'off'))
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"parent_id" uuid,
	"role" text NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"status" text NOT NULL,
	"model_profile_id" text,
	"prompt_tokens" integer,
	"completion_tokens" integer,
	"finish_reason" text,
	"feedback" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	CONSTRAINT "messages_session_id_id_uq" UNIQUE("session_id","id"),
	CONSTRAINT "messages_role_check" CHECK ("messages"."role" IN ('system', 'user', 'assistant')),
	CONSTRAINT "messages_status_check" CHECK ("messages"."status" IN ('streaming', 'complete', 'cancelled', 'failed', 'blocked')),
	CONSTRAINT "messages_feedback_check" CHECK ("messages"."feedback" IN (-1, 1))
);
--> statement-breakpoint
CREATE TABLE "dead_letters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic" text NOT NULL,
	"key" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"error" text NOT NULL,
	"attempts" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replayed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "outbox_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"topic" text NOT NULL,
	"key" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "processed_events" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_events_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE TABLE "image_generation_outputs" (
	"generation_id" uuid NOT NULL,
	"blob_id" text NOT NULL,
	"seed" integer NOT NULL,
	"chosen" boolean DEFAULT false NOT NULL,
	CONSTRAINT "image_generation_outputs_pk" PRIMARY KEY("generation_id","blob_id")
);
--> statement-breakpoint
CREATE TABLE "image_generations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"model_profile_id" text NOT NULL,
	"prompt" text NOT NULL,
	"negative_prompt" text,
	"seeds" integer[] NOT NULL,
	"steps" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "image_generations_status_check" CHECK ("image_generations"."status" IN ('queued', 'running', 'succeeded', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "lorebook_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"character_id" uuid NOT NULL,
	"keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"secondary_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"content" text NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"insertion_order" integer DEFAULT 0 NOT NULL,
	"position" text DEFAULT 'before_char' NOT NULL,
	"constant" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"use_semantic" boolean DEFAULT false NOT NULL,
	"embedding" vector(1024),
	"embed_model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lorebook_entries_position_check" CHECK ("lorebook_entries"."position" IN ('before_char', 'after_char'))
);
--> statement-breakpoint
CREATE TABLE "memory_chunks" (
	"id" text PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"start_msg_id" uuid NOT NULL,
	"end_msg_id" uuid NOT NULL,
	"text" text NOT NULL,
	"embedding" vector(1024),
	"embed_model" text NOT NULL,
	"branch_leaf_id" uuid,
	"invalidated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_chunks_id_check" CHECK ("memory_chunks"."id" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "memory_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"predicate" text NOT NULL,
	"object" text NOT NULL,
	"importance" smallint NOT NULL,
	"source_msg_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"superseded_by" uuid,
	"branch_leaf_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_facts_importance_check" CHECK ("memory_facts"."importance" BETWEEN 1 AND 10)
);
--> statement-breakpoint
CREATE TABLE "pinned_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"content" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session_summaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"level" smallint NOT NULL,
	"start_msg_id" uuid NOT NULL,
	"end_msg_id" uuid NOT NULL,
	"content" text NOT NULL,
	"token_count" integer NOT NULL,
	"branch_leaf_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_summaries_range_uq" UNIQUE("session_id","level","start_msg_id","end_msg_id"),
	CONSTRAINT "session_summaries_level_check" CHECK ("session_summaries"."level" >= 0)
);
--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid,
	"message_id" uuid,
	"profile_id" text NOT NULL,
	"purpose" text NOT NULL,
	"prompt_snapshot" jsonb,
	"prompt_tokens" integer,
	"cached_tokens_est" integer,
	"completion_tokens" integer,
	"ttft_ms" integer,
	"total_ms" integer,
	"rerank_applied" boolean DEFAULT false NOT NULL,
	"rerank_provider" text,
	"rerank_ms" integer,
	"fallback_reason" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_calls_purpose_check" CHECK ("llm_calls"."purpose" IN ('chat', 'summarize', 'extract', 'embed', 'rerank', 'image_prompt'))
);
--> statement-breakpoint
CREATE TABLE "app_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gpu_lease" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"mode" text NOT NULL,
	"holder" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "gpu_lease_singleton_check" CHECK ("gpu_lease"."id" = 1),
	CONSTRAINT "gpu_lease_mode_check" CHECK ("gpu_lease"."mode" IN ('shared', 'exclusive'))
);
--> statement-breakpoint
CREATE TABLE "personas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"display_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "blob_variants" ADD CONSTRAINT "blob_variants_blob_id_blobs_id_fk" FOREIGN KEY ("blob_id") REFERENCES "public"."blobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blob_variants" ADD CONSTRAINT "blob_variants_variant_blob_id_blobs_id_fk" FOREIGN KEY ("variant_blob_id") REFERENCES "public"."blobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_assets" ADD CONSTRAINT "character_assets_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_assets" ADD CONSTRAINT "character_assets_blob_id_blobs_id_fk" FOREIGN KEY ("blob_id") REFERENCES "public"."blobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_imports" ADD CONSTRAINT "character_imports_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_imports" ADD CONSTRAINT "character_imports_original_blob_id_blobs_id_fk" FOREIGN KEY ("original_blob_id") REFERENCES "public"."blobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_search" ADD CONSTRAINT "character_search_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_tags" ADD CONSTRAINT "character_tags_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_tags" ADD CONSTRAINT "character_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "character_versions" ADD CONSTRAINT "character_versions_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_current_version_id_character_versions_id_fk" FOREIGN KEY ("current_version_id") REFERENCES "public"."character_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_character_version_id_character_versions_id_fk" FOREIGN KEY ("character_version_id") REFERENCES "public"."character_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_persona_id_personas_id_fk" FOREIGN KEY ("persona_id") REFERENCES "public"."personas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_active_leaf_id_messages_id_fk" FOREIGN KEY ("active_leaf_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_summary_watermark_id_messages_id_fk" FOREIGN KEY ("summary_watermark_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_session_id_chat_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_session_parent_fk" FOREIGN KEY ("session_id","parent_id") REFERENCES "public"."messages"("session_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_generation_outputs" ADD CONSTRAINT "image_generation_outputs_generation_id_image_generations_id_fk" FOREIGN KEY ("generation_id") REFERENCES "public"."image_generations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_generation_outputs" ADD CONSTRAINT "image_generation_outputs_blob_id_blobs_id_fk" FOREIGN KEY ("blob_id") REFERENCES "public"."blobs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_generations" ADD CONSTRAINT "image_generations_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lorebook_entries" ADD CONSTRAINT "lorebook_entries_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_chunks" ADD CONSTRAINT "memory_chunks_session_id_chat_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_facts" ADD CONSTRAINT "memory_facts_session_id_chat_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_facts" ADD CONSTRAINT "memory_facts_superseded_by_memory_facts_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."memory_facts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pinned_notes" ADD CONSTRAINT "pinned_notes_session_id_chat_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_summaries" ADD CONSTRAINT "session_summaries_session_id_chat_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_session_id_chat_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."chat_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personas" ADD CONSTRAINT "personas_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "blob_variants_variant_blob_id_idx" ON "blob_variants" USING btree ("variant_blob_id");--> statement-breakpoint
CREATE UNIQUE INDEX "character_assets_primary_avatar_uq" ON "character_assets" USING btree ("character_id") WHERE "character_assets"."kind" = 'avatar' AND "character_assets"."is_primary";--> statement-breakpoint
CREATE INDEX "character_assets_blob_id_idx" ON "character_assets" USING btree ("blob_id");--> statement-breakpoint
CREATE INDEX "character_assets_character_kind_idx" ON "character_assets" USING btree ("character_id","kind");--> statement-breakpoint
CREATE INDEX "character_imports_character_id_idx" ON "character_imports" USING btree ("character_id");--> statement-breakpoint
CREATE INDEX "character_imports_original_blob_id_idx" ON "character_imports" USING btree ("original_blob_id");--> statement-breakpoint
CREATE INDEX "character_search_search_text_trgm_idx" ON "character_search" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "character_search_embedding_hnsw_idx" ON "character_search" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "character_tags_tag_id_idx" ON "character_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE INDEX "characters_owner_updated_idx" ON "characters" USING btree ("owner_id","updated_at" DESC NULLS LAST) WHERE "characters"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "characters_current_version_id_idx" ON "characters" USING btree ("current_version_id");--> statement-breakpoint
CREATE INDEX "chat_sessions_owner_last_active_idx" ON "chat_sessions" USING btree ("owner_id","last_active_at" DESC NULLS LAST) WHERE "chat_sessions"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "chat_sessions_character_id_idx" ON "chat_sessions" USING btree ("character_id");--> statement-breakpoint
CREATE INDEX "chat_sessions_character_version_id_idx" ON "chat_sessions" USING btree ("character_version_id");--> statement-breakpoint
CREATE INDEX "chat_sessions_persona_id_idx" ON "chat_sessions" USING btree ("persona_id");--> statement-breakpoint
CREATE INDEX "chat_sessions_active_leaf_id_idx" ON "chat_sessions" USING btree ("active_leaf_id");--> statement-breakpoint
CREATE INDEX "chat_sessions_summary_watermark_id_idx" ON "chat_sessions" USING btree ("summary_watermark_id");--> statement-breakpoint
CREATE INDEX "messages_parent_id_idx" ON "messages" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "dead_letters_topic_created_idx" ON "dead_letters" USING btree ("topic","created_at");--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "outbox" USING btree ("id") WHERE "outbox"."published_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "image_generation_outputs_chosen_uq" ON "image_generation_outputs" USING btree ("generation_id") WHERE "image_generation_outputs"."chosen";--> statement-breakpoint
CREATE INDEX "image_generation_outputs_blob_id_idx" ON "image_generation_outputs" USING btree ("blob_id");--> statement-breakpoint
CREATE INDEX "image_generations_character_created_idx" ON "image_generations" USING btree ("character_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "lorebook_entries_character_id_idx" ON "lorebook_entries" USING btree ("character_id");--> statement-breakpoint
CREATE INDEX "memory_chunks_embedding_hnsw_idx" ON "memory_chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "memory_chunks_text_trgm_idx" ON "memory_chunks" USING gin ("text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "memory_chunks_session_active_idx" ON "memory_chunks" USING btree ("session_id") WHERE "memory_chunks"."invalidated_at" IS NULL;--> statement-breakpoint
CREATE INDEX "memory_chunks_session_id_idx" ON "memory_chunks" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "memory_facts_session_id_idx" ON "memory_facts" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "memory_facts_superseded_by_idx" ON "memory_facts" USING btree ("superseded_by");--> statement-breakpoint
CREATE INDEX "pinned_notes_session_sort_idx" ON "pinned_notes" USING btree ("session_id","sort_order");--> statement-breakpoint
CREATE INDEX "llm_calls_session_created_idx" ON "llm_calls" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX "llm_calls_message_id_idx" ON "llm_calls" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "personas_owner_default_uq" ON "personas" USING btree ("owner_id") WHERE "personas"."is_default";