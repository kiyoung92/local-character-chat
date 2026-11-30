import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

// 커밋된 마이그레이션 파일(SQL, 저널, 스냅샷)의 정적 일관성. DB 없이 파일만 읽는다.

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '..', 'migrations');
const META_DIR = path.join(MIGRATIONS_DIR, 'meta');

const JournalEntrySchema = z.object({
  idx: z.number(),
  version: z.string(),
  when: z.number(),
  tag: z.string(),
  breakpoints: z.boolean(),
});
type JournalEntry = z.infer<typeof JournalEntrySchema>;

// 0003 스냅샷에서 personas 테이블 부분만 검사한다
const PersonasSnapshotSchema = z.object({
  tables: z.record(
    z.string(),
    z.object({
      columns: z.record(z.string(), z.object({ type: z.string(), notNull: z.boolean() })),
      indexes: z.record(z.string(), z.unknown()),
      checkConstraints: z.record(z.string(), z.object({ value: z.string() })),
    }),
  ),
});

interface Snapshot {
  readonly id: string;
  readonly prevId: string;
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function readJournal(): readonly JournalEntry[] {
  const journal = readJson(path.join(META_DIR, '_journal.json'));
  if (typeof journal !== 'object' || journal === null || !('entries' in journal) || !Array.isArray(journal.entries)) {
    throw new Error('unexpected journal format');
  }
  return z.array(JournalEntrySchema).parse(journal.entries);
}

function readSnapshot(prefix: string): Snapshot {
  const snapshot = readJson(path.join(META_DIR, `${prefix}_snapshot.json`));
  if (
    typeof snapshot !== 'object' ||
    snapshot === null ||
    !('id' in snapshot) ||
    typeof snapshot.id !== 'string' ||
    !('prevId' in snapshot) ||
    typeof snapshot.prevId !== 'string'
  ) {
    throw new Error(`unexpected snapshot format: ${prefix}`);
  }
  return { id: snapshot.id, prevId: snapshot.prevId };
}

function readSql(tag: string): string {
  return readFileSync(path.join(MIGRATIONS_DIR, `${tag}.sql`), 'utf8');
}

describe('마이그레이션 저널', () => {
  const entries = readJournal();

  it('0000~0004 다섯 건이 순서대로 있고 idx가 0부터 이어진다', () => {
    expect(entries.map((entry) => entry.tag)).toEqual([
      '0000_extensions',
      '0001_init',
      '0002_character_versions_guard',
      '0003_personas_soft_delete',
      '0004_chat_streaming',
    ]);
    expect(entries.map((entry) => entry.idx)).toEqual([0, 1, 2, 3, 4]);
  });

  it('when(생성 시각)은 엄격히 증가한다 (drizzle은 when 순서로 적용 여부를 판단한다)', () => {
    for (let index = 1; index < entries.length; index += 1) {
      expect(entries[index]?.when, entries[index]?.tag).toBeGreaterThan(entries[index - 1]?.when ?? Number.POSITIVE_INFINITY);
    }
  });

  it('모든 항목은 breakpoints이고 대응하는 SQL 파일이 있다', () => {
    const files = new Set(readdirSync(MIGRATIONS_DIR));
    for (const entry of entries) {
      expect(entry.breakpoints, entry.tag).toBe(true);
      expect(files.has(`${entry.tag}.sql`), entry.tag).toBe(true);
    }
  });

  it('저널에 없는 SQL 파일은 없다', () => {
    const sqlFiles = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
    expect(sqlFiles).toEqual(entries.map((entry) => `${entry.tag}.sql`).sort());
  });
});

describe('마이그레이션 스냅샷', () => {
  it('저널 항목마다 스냅샷이 있고 id/prevId 체인이 끊기지 않는다', () => {
    const snapshots = readJournal().map((entry) => readSnapshot(entry.tag.slice(0, 4)));

    expect(snapshots[0]?.prevId).toBe('00000000-0000-0000-0000-000000000000');
    for (let index = 1; index < snapshots.length; index += 1) {
      expect(snapshots[index]?.prevId, `snapshot ${String(index)}`).toBe(snapshots[index - 1]?.id);
    }
    // 스냅샷 id는 서로 달라야 한다 (재생성하면서 id가 겹치면 drizzle-kit check가 실패한다)
    expect(new Set(snapshots.map((snapshot) => snapshot.id)).size).toBe(snapshots.length);
  });

  it('0003 스냅샷의 personas에는 deleted_at 컬럼, 목록 인덱스, CHECK 제약이 있고 기본 유니크 인덱스는 유지된다', () => {
    const snapshot = PersonasSnapshotSchema.parse(readJson(path.join(META_DIR, '0003_snapshot.json')));
    const personas = snapshot.tables['public.personas'];

    expect(personas?.columns['deleted_at']).toMatchObject({ type: 'timestamp with time zone', notNull: false });
    expect(Object.keys(personas?.indexes ?? {}).sort()).toEqual(['personas_owner_created_idx', 'personas_owner_default_uq']);
    expect(personas?.checkConstraints['personas_deleted_not_default_check']?.value).toBe(
      '"personas"."deleted_at" IS NULL OR NOT "personas"."is_default"',
    );
  });

  it('0001 스냅샷에는 characters_current_version_id_idx가 있고 0002~0004 스냅샷에도 그대로 유지된다', () => {
    for (const prefix of ['0001', '0002', '0003', '0004']) {
      const snapshot = readJson(path.join(META_DIR, `${prefix}_snapshot.json`));
      const serialized = JSON.stringify(snapshot);
      expect(serialized, prefix).toContain('characters_current_version_id_idx');
    }
  });
});

const ChatStreamingSnapshotSchema = z.object({
  tables: z.record(
    z.string(),
    z.object({
      columns: z.record(z.string(), z.object({ type: z.string(), notNull: z.boolean() })),
      indexes: z.record(z.string(), z.object({ isUnique: z.boolean(), where: z.string().optional() })),
      foreignKeys: z.record(
        z.string(),
        z.object({ tableTo: z.string(), columnsFrom: z.array(z.string()), onDelete: z.string().optional() }),
      ),
      compositePrimaryKeys: z.record(z.string(), z.object({ columns: z.array(z.string()) })),
      checkConstraints: z.record(z.string(), z.object({ value: z.string() })),
    }),
  ),
});

describe('0004_chat_streaming (I6, AC19)', () => {
  const snapshot = ChatStreamingSnapshotSchema.parse(readJson(path.join(META_DIR, '0004_snapshot.json')));
  const idempotency = snapshot.tables['public.idempotency_keys'];
  const messages = snapshot.tables['public.messages'];

  it('스냅샷에 idempotency_keys가 있고 컬럼 7개, 모두 NOT NULL', () => {
    expect(Object.keys(idempotency?.columns ?? {}).sort()).toEqual([
      'assistant_message_id',
      'created_at',
      'key',
      'owner_id',
      'request_hash',
      'session_id',
      'user_message_id',
    ]);
    for (const [name, column] of Object.entries(idempotency?.columns ?? {})) {
      expect(column.notNull, name).toBe(true);
    }
  });

  it('(owner_id, key) 복합 기본키와 세션 인덱스, 두 개의 cascade FK가 있고 messages FK는 없다', () => {
    expect(idempotency?.compositePrimaryKeys['idempotency_keys_pk']?.columns).toEqual(['owner_id', 'key']);
    expect(Object.keys(idempotency?.indexes ?? {})).toEqual(['idempotency_keys_session_id_idx']);
    const foreignKeys = Object.values(idempotency?.foreignKeys ?? {});
    expect(foreignKeys.map((foreignKey) => foreignKey.tableTo).sort()).toEqual(['chat_sessions', 'users']);
    for (const foreignKey of foreignKeys) {
      expect(foreignKey.onDelete).toBe('cascade');
    }
  });

  it('idempotency_keys CHECK: 키 길이 8~128, 요청 해시는 소문자 sha256 hex', () => {
    expect(idempotency?.checkConstraints['idempotency_keys_key_check']?.value).toBe(
      'char_length("idempotency_keys"."key") BETWEEN 8 AND 128',
    );
    expect(idempotency?.checkConstraints['idempotency_keys_request_hash_check']?.value).toBe(
      '"idempotency_keys"."request_hash" ~ \'^[0-9a-f]{64}$\'',
    );
  });

  it('messages.error_code는 null 허용 text이고 CHECK 두 개와 streaming 부분 인덱스가 있다', () => {
    expect(messages?.columns['error_code']).toEqual(expect.objectContaining({ type: 'text', notNull: false }));
    expect(messages?.checkConstraints['messages_error_code_check']?.value).toBe(
      '"messages"."error_code" IN (\'ollama_unavailable\', \'model_not_installed\', \'timeout\', \'interrupted\', \'internal\')',
    );
    expect(messages?.checkConstraints['messages_error_code_status_check']?.value).toBe(
      '"messages"."error_code" IS NULL OR "messages"."status" = \'failed\'',
    );
    expect(messages?.indexes['messages_streaming_idx']).toMatchObject({
      isUnique: false,
      where: '"messages"."status" = \'streaming\'',
    });
  });

  it('messages.finish_reason: 값 CHECK(stop/length)와 complete 상태 CHECK가 스냅샷과 SQL에 있다 (DB-1)', async () => {
    expect(messages?.checkConstraints['messages_finish_reason_check']?.value).toBe('"messages"."finish_reason" IN (\'stop\', \'length\')');
    expect(messages?.checkConstraints['messages_finish_reason_status_check']?.value).toBe(
      '"messages"."finish_reason" IS NULL OR "messages"."status" = \'complete\'',
    );
    const { FINISH_REASONS } = await import('@lcc/shared');
    const sql = readSql('0004_chat_streaming');
    const list = FINISH_REASONS.map((reason) => `'${reason}'`).join(', ');
    expect(sql).toContain(`CHECK ("messages"."finish_reason" IN (${list}))`);
    expect(sql).toContain('CHECK ("messages"."finish_reason" IS NULL OR "messages"."status" = \'complete\')');
  });

  it('SQL은 추가만 한다 (DROP/RENAME/TRUNCATE/DELETE/UPDATE 없음, expand-only)', () => {
    const sql = readSql('0004_chat_streaming');
    for (const forbidden of [/\bDROP\b/i, /\bRENAME\b/i, /\bTRUNCATE\b/i, /\bDELETE FROM\b/i, /^\s*UPDATE\s+"/im]) {
      expect(sql, String(forbidden)).not.toMatch(forbidden);
    }
    expect(sql).toContain('CREATE TABLE "idempotency_keys"');
    expect(sql).toContain('ALTER TABLE "messages" ADD COLUMN "error_code" text;');
    expect(sql).toContain('CREATE INDEX "messages_streaming_idx" ON "messages" USING btree ("id") WHERE "messages"."status" = \'streaming\'');
  });

  it('error_code CHECK의 값 목록이 공유 상수(GENERATION_ERROR_CODES)와 같다', async () => {
    const { GENERATION_ERROR_CODES } = await import('@lcc/shared');
    const sql = readSql('0004_chat_streaming');
    const list = GENERATION_ERROR_CODES.map((code) => `'${code}'`).join(', ');
    expect(sql).toContain(`CHECK ("messages"."error_code" IN (${list}))`);
  });
});

describe('0001_init.sql', () => {
  it('characters.current_version_id에 btree 인덱스를 만든다', () => {
    expect(readSql('0001_init')).toMatch(
      /CREATE INDEX "characters_current_version_id_idx" ON "characters" USING btree \("current_version_id"\)/,
    );
  });
});

describe('0003_personas_soft_delete.sql', () => {
  const sql = readSql('0003_personas_soft_delete');

  it('deleted_at 컬럼을 NULL 허용 timestamptz로 추가한다', () => {
    expect(sql).toContain('ALTER TABLE "personas" ADD COLUMN "deleted_at" timestamp with time zone;');
    expect(sql).not.toMatch(/"deleted_at" timestamp with time zone (NOT NULL|DEFAULT)/);
  });

  it('목록용 부분 인덱스는 (owner_id, created_at, id) btree이고 삭제되지 않은 행만 담는다', () => {
    expect(sql).toContain(
      'CREATE INDEX "personas_owner_created_idx" ON "personas" USING btree ("owner_id","created_at","id") WHERE "personas"."deleted_at" IS NULL;',
    );
  });

  it('삭제된 페르소나는 기본일 수 없다는 CHECK 제약을 추가한다', () => {
    expect(sql).toContain(
      'ALTER TABLE "personas" ADD CONSTRAINT "personas_deleted_not_default_check" CHECK ("personas"."deleted_at" IS NULL OR NOT "personas"."is_default");',
    );
  });

  it('기존 기본 페르소나 유니크 인덱스와 다른 테이블은 건드리지 않는다 (DROP/다른 ALTER 없음)', () => {
    expect(sql).not.toMatch(/\bDROP\b/);
    expect(sql).not.toContain('personas_owner_default_uq');
    expect(sql.match(/ALTER TABLE "(\w+)"/g)?.every((statement) => statement === 'ALTER TABLE "personas"')).toBe(true);
  });

  it('문장 사이에 statement-breakpoint가 있다 (문장별 실행)', () => {
    expect(sql.match(/--> statement-breakpoint/g)).toHaveLength(2);
  });
});

describe('0002_character_versions_guard.sql (DB-3)', () => {
  const sql = readSql('0002_character_versions_guard');

  it('함수는 public 스키마에 만들고 search_path를 pg_catalog, public으로 고정한다', () => {
    expect(sql).toMatch(/CREATE FUNCTION public\.character_versions_guard\(\) RETURNS trigger/);
    expect(sql).toMatch(/SET search_path = pg_catalog, public/);
  });

  it('함수 본문은 characters를 public으로 한정해 참조한다', () => {
    expect(sql).toContain('FROM public.characters WHERE id = OLD.character_id');
    // 한정되지 않은 characters 참조가 없다
    expect(sql).not.toMatch(/\bFROM characters\b/);
  });

  it('트리거는 public.character_versions에 BEFORE UPDATE OR DELETE, 행 단위로 걸리고 public 함수를 실행한다', () => {
    expect(sql).toMatch(/CREATE TRIGGER character_versions_guard BEFORE UPDATE OR DELETE ON public\.character_versions/);
    expect(sql).toMatch(/FOR EACH ROW EXECUTE FUNCTION public\.character_versions_guard\(\)/);
  });

  it('위반은 SQLSTATE 23000으로 거부한다', () => {
    expect(sql.match(/ERRCODE = '23000'/g)).toHaveLength(2);
  });

  it('함수와 트리거 사이에 statement-breakpoint가 있다 (문장별 실행)', () => {
    expect(sql).toContain('$$;--> statement-breakpoint');
  });
});
