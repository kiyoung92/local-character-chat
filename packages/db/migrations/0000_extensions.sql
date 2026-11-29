-- 0000_extensions: pgvector(vector 타입, HNSW)와 pg_trgm(gin_trgm_ops)을 활성화한다.
-- 0001_init의 vector 컬럼과 HNSW/GIN 인덱스보다 먼저 적용되어야 한다.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;
