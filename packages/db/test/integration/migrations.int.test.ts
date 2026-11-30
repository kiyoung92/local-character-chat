import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runMigrations } from '../../src/index.js';
import { startEmptyDatabase } from './support.js';
import type { TestDatabase } from './support.js';

// AC3: 빈 데이터베이스에 마이그레이션을 적용해 확장, 27개 테이블, 인덱스를 만든다. 재실행은 no-op이다.

const EXPECTED_TABLES = [
  'app_settings',
  'blob_variants',
  'blobs',
  'character_assets',
  'character_imports',
  'character_search',
  'character_tags',
  'character_versions',
  'characters',
  'chat_sessions',
  'dead_letters',
  'gpu_lease',
  'idempotency_keys',
  'image_generation_outputs',
  'image_generations',
  'llm_calls',
  'lorebook_entries',
  'memory_chunks',
  'memory_facts',
  'messages',
  'outbox',
  'personas',
  'pinned_notes',
  'processed_events',
  'session_summaries',
  'tags',
  'users',
];

let database: TestDatabase;

beforeAll(async () => {
  // 마이그레이션 적용 전 상태를 먼저 확인하기 위해 빈 DB로 시작한다
  database = await startEmptyDatabase();
});

afterAll(async () => {
  await database.stop();
});

async function publicTables(): Promise<string[]> {
  const result = await database.client.pool.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
  );
  return result.rows.map((row) => row.table_name);
}

async function indexDefinition(name: string): Promise<string> {
  const result = await database.client.pool.query<{ indexdef: string }>(
    "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1",
    [name],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(`index ${name} does not exist`);
  }
  return row.indexdef;
}

async function appliedMigrationCount(): Promise<number> {
  const result = await database.client.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations');
  return Number(result.rows[0]?.count ?? '0');
}

describe('마이그레이션 적용 (빈 DB)', () => {
  it('적용 전에는 public 스키마에 테이블이 없다', async () => {
    expect(await publicTables()).toEqual([]);
  });

  it('마이그레이션을 적용하면 오류 없이 끝난다', async () => {
    await expect(runMigrations(database.client.db)).resolves.toBeUndefined();
  });

  it('확장 vector와 pg_trgm이 설치된다', async () => {
    const result = await database.client.pool.query<{ extname: string }>(
      "SELECT extname FROM pg_extension WHERE extname IN ('vector', 'pg_trgm') ORDER BY extname",
    );
    expect(result.rows.map((row) => row.extname)).toEqual(['pg_trgm', 'vector']);
  });

  it('설계 §11의 26개 테이블 + 0004의 idempotency_keys, 모두 27개 테이블이 정확히 만들어진다', async () => {
    const tables = await publicTables();
    expect(tables).toHaveLength(27);
    expect(tables).toEqual(EXPECTED_TABLES);
  });

  it('마이그레이션 다섯 건이 기록된다 (0000 확장, 0001 init, 0002 character_versions 가드, 0003 personas soft delete, 0004 chat streaming)', async () => {
    expect(await appliedMigrationCount()).toBe(5);
  });
});

describe('인덱스 (pg_indexes)', () => {
  it('character_search.embedding과 memory_chunks.embedding에 HNSW(vector_cosine_ops) 인덱스가 있다', async () => {
    for (const name of ['character_search_embedding_hnsw_idx', 'memory_chunks_embedding_hnsw_idx']) {
      const definition = await indexDefinition(name);
      expect(definition, name).toContain('USING hnsw');
      expect(definition, name).toContain('(embedding vector_cosine_ops)');
    }
  });

  it('character_search.search_text와 memory_chunks.text에 GIN trigram 인덱스가 있다', async () => {
    expect(await indexDefinition('character_search_search_text_trgm_idx')).toMatch(/USING gin \(search_text gin_trgm_ops\)/);
    expect(await indexDefinition('memory_chunks_text_trgm_idx')).toMatch(/USING gin \(text gin_trgm_ops\)/);
  });

  it('outbox 미발행 부분 인덱스: (id) WHERE published_at IS NULL', async () => {
    const definition = await indexDefinition('outbox_unpublished_idx');
    expect(definition).toContain('USING btree (id)');
    expect(definition).toContain('WHERE (published_at IS NULL)');
  });

  it('memory_chunks 활성 부분 인덱스: (session_id) WHERE invalidated_at IS NULL', async () => {
    const definition = await indexDefinition('memory_chunks_session_active_idx');
    expect(definition).toContain('(session_id)');
    expect(definition).toContain('WHERE (invalidated_at IS NULL)');
  });

  it('대표 아바타는 캐릭터당 하나: UNIQUE (character_id) WHERE kind = avatar AND is_primary', async () => {
    const definition = await indexDefinition('character_assets_primary_avatar_uq');
    expect(definition).toContain('CREATE UNIQUE INDEX');
    expect(definition).toContain('(character_id)');
    expect(definition).toContain("kind = 'avatar'");
    expect(definition).toContain('is_primary');
  });

  it('messages: (session_id, id)는 복합 FK의 참조 대상 UNIQUE 제약이고 (parent_id) 인덱스가 있다', async () => {
    // 예전의 일반 인덱스(messages_session_id_id_idx)는 UNIQUE 제약(messages_session_id_id_uq)으로 대체됐다
    const unique = await indexDefinition('messages_session_id_id_uq');
    expect(unique).toContain('CREATE UNIQUE INDEX');
    expect(unique).toContain('USING btree (session_id, id)');
    await expect(indexDefinition('messages_session_id_id_idx')).rejects.toThrow('does not exist');
    expect(await indexDefinition('messages_parent_id_idx')).toContain('USING btree (parent_id)');

    const constraint = await database.client.pool.query<{ contype: string; columns: string }>(
      `SELECT c.contype::text AS contype, string_agg(a.attname, ',' ORDER BY k.ord) AS columns
         FROM pg_constraint c
         CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
        WHERE c.conname = 'messages_session_id_id_uq'
        GROUP BY c.oid, c.contype`,
    );
    expect(constraint.rows).toEqual([{ contype: 'u', columns: 'session_id,id' }]);
  });

  it('character_versions: UNIQUE(character_id, version_no) 제약', async () => {
    const result = await database.client.pool.query<{ contype: string; columns: string }>(
      `SELECT c.contype::text AS contype,
              string_agg(a.attname, ',' ORDER BY k.ord) AS columns
         FROM pg_constraint c
         CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
        WHERE c.conrelid = 'character_versions'::regclass AND c.contype = 'u'
        GROUP BY c.oid, c.contype`,
    );
    expect(result.rows).toEqual([{ contype: 'u', columns: 'character_id,version_no' }]);
  });

  it('그 밖의 부분/유니크 인덱스도 설계대로다', async () => {
    expect(await indexDefinition('personas_owner_default_uq')).toContain('WHERE is_default');
    // 0003: 삭제되지 않은 페르소나 목록용 부분 인덱스 (owner_id, created_at, id)
    const personasList = await indexDefinition('personas_owner_created_idx');
    expect(personasList).toContain('USING btree (owner_id, created_at, id)');
    expect(personasList).toContain('WHERE (deleted_at IS NULL)');
    expect(await indexDefinition('image_generation_outputs_chosen_uq')).toContain('WHERE chosen');
    expect(await indexDefinition('characters_owner_updated_idx')).toContain('WHERE (deleted_at IS NULL)');
    expect(await indexDefinition('chat_sessions_owner_last_active_idx')).toContain('WHERE (deleted_at IS NULL)');
    // memory_facts의 세션 인덱스는 세션 삭제 cascade(RI 검사)에 쓰이도록 전체(부분 아님) 인덱스가 됐다
    const facts = await indexDefinition('memory_facts_session_id_idx');
    expect(facts).toContain('USING btree (session_id)');
    expect(facts).not.toContain('WHERE');
    await expect(indexDefinition('memory_facts_session_active_idx')).rejects.toThrow('does not exist');
  });

  // FK 참조 측 인덱스 (참조 대상 행 삭제 시 RI 검사/cascade가 순차 스캔하지 않게 한다)
  const FK_SUPPORT_INDEXES: readonly (readonly [string, string])[] = [
    ['chat_sessions_character_version_id_idx', '(character_version_id)'],
    ['chat_sessions_persona_id_idx', '(persona_id)'],
    ['chat_sessions_active_leaf_id_idx', '(active_leaf_id)'],
    ['chat_sessions_summary_watermark_id_idx', '(summary_watermark_id)'],
    ['character_assets_character_kind_idx', '(character_id, kind)'],
    ['character_imports_original_blob_id_idx', '(original_blob_id)'],
    ['memory_chunks_session_id_idx', '(session_id)'],
    ['memory_facts_superseded_by_idx', '(superseded_by)'],
    // 캐릭터가 지워질 때 characters.current_version_id(SET NULL)를 가리키는 버전 삭제의 RI 검사가 순차 스캔하지 않게 한다
    ['characters_current_version_id_idx', '(current_version_id)'],
  ];

  for (const [name, columns] of FK_SUPPORT_INDEXES) {
    it(`${name}: 전체(부분 아님) btree 인덱스 ${columns}`, async () => {
      const definition = await indexDefinition(name);
      expect(definition).toContain(`USING btree ${columns}`);
      expect(definition).not.toContain('WHERE');
    });
  }

  it('memory_chunks는 검색용 부분 인덱스와 cascade용 전체 인덱스를 함께 가진다', async () => {
    expect(await indexDefinition('memory_chunks_session_active_idx')).toContain('WHERE (invalidated_at IS NULL)');
    expect(await indexDefinition('memory_chunks_session_id_idx')).not.toContain('WHERE');
  });
});

// 모든 FK의 컬럼 집합은 앞쪽 컬럼이 일치하는 전체(부분 아님) btree 인덱스를 가져야 한다 (참조 대상 삭제/갱신 시 순차 스캔 방지).
// 의도적으로 그렇지 않은 FK는 아래 허용 목록에 이유와 함께 적는다. 목록이 낡지 않도록 아래 테스트가 각 항목을 다시 확인한다.
interface UnindexedForeignKey {
  readonly reason: string;
  // 같은 앞쪽 컬럼을 가진 부분 인덱스만 있는 경우 그 인덱스 (RI 검사에는 쓰이지 않는다)
  readonly partialIndex?: string;
  // 정확히 일치하지는 않지만 FK 검사의 선택도를 보장하는 인덱스
  readonly alternativeIndex?: string;
}

const UNINDEXED_FOREIGN_KEYS: Readonly<Record<string, UnindexedForeignKey>> = {
  // 단일 사용자 로컬 앱: 사용자 삭제(전체 초기화)는 드물고 사용자·소유 행 수가 작다. 조회용 부분 인덱스(deleted_at IS NULL)만 둔다.
  'characters(owner_id)': { reason: '사용자 삭제는 드물다 (소유자 조회는 부분 인덱스가 담당)', partialIndex: 'characters_owner_updated_idx' },
  'chat_sessions(owner_id)': { reason: '사용자 삭제는 드물다 (소유자 조회는 부분 인덱스가 담당)', partialIndex: 'chat_sessions_owner_last_active_idx' },
  'personas(owner_id)': { reason: '사용자 삭제는 드물다 (기본 페르소나 유니크 부분 인덱스만 있다)', partialIndex: 'personas_owner_default_uq' },
  // 복합 FK (session_id, parent_id) -> (session_id, id): 부모 삭제 cascade는 parent_id로 자식을 찾는다.
  // 메시지 id는 UUIDv7로 전역 유일하므로 session_id를 더해도 선택도가 늘지 않아 (parent_id) 인덱스로 충분하다.
  'messages(session_id,parent_id)': { reason: '(parent_id) 인덱스가 같은 일을 한다', alternativeIndex: 'messages_parent_id_idx' },
};

describe('FK 참조 측 인덱스 커버리지', () => {
  interface ForeignKeyRow {
    readonly constraint_name: string;
    readonly table_name: string;
    readonly columns: string;
    readonly has_full_index: boolean;
    readonly has_partial_only: boolean;
  }

  // 각 FK에 대해: 앞쪽 컬럼이 FK 컬럼 집합과 같은 전체 btree 인덱스가 있는지(has_full_index)와,
  // 전체 인덱스는 없고 같은 앞쪽 컬럼의 부분 인덱스만 있는지(has_partial_only)를 구한다.
  async function coverage(): Promise<ForeignKeyRow[]> {
    const result = await database.client.pool.query<ForeignKeyRow>(
      `SELECT c.conname AS constraint_name,
              c.conrelid::regclass::text AS table_name,
              (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                 FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS columns,
              EXISTS (
                SELECT 1 FROM pg_index i
                  JOIN pg_class ic ON ic.oid = i.indexrelid
                  JOIN pg_am am ON am.oid = ic.relam
                 WHERE i.indrelid = c.conrelid AND am.amname = 'btree' AND i.indisvalid AND i.indpred IS NULL
                   AND (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)] <@ c.conkey
                   AND c.conkey <@ (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)]
              ) AS has_full_index,
              EXISTS (
                SELECT 1 FROM pg_index i
                  JOIN pg_class ic ON ic.oid = i.indexrelid
                 WHERE i.indrelid = c.conrelid AND i.indisvalid AND i.indpred IS NOT NULL
                   AND (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)] <@ c.conkey
                   AND c.conkey <@ (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(c.conkey)]
              ) AS has_partial_only
         FROM pg_constraint c
        WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
        ORDER BY c.conrelid::regclass::text, c.conname`,
    );
    return result.rows;
  }

  it('모든 FK가 전체 btree 인덱스로 커버되고, 예외는 허용 목록에 있는 것뿐이다', async () => {
    const rows = await coverage();
    // 조회가 빈 결과로 통과하지 않도록 하한을 둔다 (현재 FK 32개)
    expect(rows.length).toBeGreaterThanOrEqual(30);

    const uncovered = rows.filter((row) => !row.has_full_index).map((row) => `${row.table_name}(${row.columns})`);

    expect(uncovered.sort()).toEqual(Object.keys(UNINDEXED_FOREIGN_KEYS).sort());
  });

  it('허용 목록의 항목은 실제로 존재하는 FK이고, 적어 둔 부분/대체 인덱스가 실제로 있다 (목록이 낡지 않았다)', async () => {
    const rows = await coverage();
    for (const [key, entry] of Object.entries(UNINDEXED_FOREIGN_KEYS)) {
      const row = rows.find((candidate) => `${candidate.table_name}(${candidate.columns})` === key);
      expect(row, key).toBeDefined();
      expect(row?.has_full_index, key).toBe(false);
      expect(row?.has_partial_only, key).toBe(entry.partialIndex !== undefined);
      if (entry.partialIndex !== undefined) {
        // 부분 인덱스는 RI 검사에 쓰이지 않으므로 커버로 치지 않는다 (그래서 허용 목록에 둔다)
        expect(await indexDefinition(entry.partialIndex), key).toContain('WHERE');
      }
      if (entry.alternativeIndex !== undefined) {
        expect(await indexDefinition(entry.alternativeIndex), key).not.toContain('WHERE');
      }
    }
  });

  it('허용 목록은 4개이고 characters(current_version_id)는 더 이상 예외가 아니라 전용 전체 인덱스로 커버된다', async () => {
    expect(Object.keys(UNINDEXED_FOREIGN_KEYS).sort()).toEqual([
      'characters(owner_id)',
      'chat_sessions(owner_id)',
      'messages(session_id,parent_id)',
      'personas(owner_id)',
    ]);

    const rows = await coverage();
    const row = rows.find((candidate) => candidate.table_name === 'characters' && candidate.columns === 'current_version_id');
    expect(row).toMatchObject({ constraint_name: 'characters_current_version_id_character_versions_id_fk', has_full_index: true });
    expect(await indexDefinition('characters_current_version_id_idx')).toBe(
      'CREATE INDEX characters_current_version_id_idx ON public.characters USING btree (current_version_id)',
    );
  });

  it('복합 FK messages_session_parent_fk는 (session_id, parent_id) 순서의 컬럼으로 검사된다 (허용 목록의 대체 인덱스 근거)', async () => {
    const rows = await coverage();
    const composite = rows.find((row) => row.constraint_name === 'messages_session_parent_fk');
    expect(composite).toMatchObject({ table_name: 'messages', columns: 'session_id,parent_id' });
  });
});

describe('character_versions 가드 트리거와 복합 FK (pg_trigger, pg_constraint)', () => {
  it('character_versions_guard 트리거가 BEFORE UPDATE OR DELETE, 행 단위, 활성 상태로 걸려 있다', async () => {
    const result = await database.client.pool.query<{ tgname: string; definition: string; tgenabled: string; tgtype: number }>(
      `SELECT t.tgname, pg_get_triggerdef(t.oid) AS definition, t.tgenabled::text AS tgenabled, t.tgtype::int AS tgtype
         FROM pg_trigger t
        WHERE t.tgrelid = 'character_versions'::regclass AND NOT t.tgisinternal`,
    );
    expect(result.rows).toHaveLength(1);
    const [trigger] = result.rows;
    expect(trigger?.tgname).toBe('character_versions_guard');
    expect(trigger?.tgenabled).toBe('O');
    // tgtype 비트: 1=ROW, 2=BEFORE, 8=DELETE, 16=UPDATE (INSERT=4와 TRUNCATE=32, INSTEAD OF=64는 없다)
    expect(trigger?.tgtype).toBe(1 | 2 | 8 | 16);
    expect(trigger?.definition).toContain('BEFORE DELETE OR UPDATE ON public.character_versions');
    expect(trigger?.definition).toContain('FOR EACH ROW');
    expect(trigger?.definition).toContain('EXECUTE FUNCTION character_versions_guard()');
  });

  it('가드 함수가 존재하고 plpgsql이다', async () => {
    const result = await database.client.pool.query<{ lang: string }>(
      `SELECT l.lanname AS lang FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.proname = 'character_versions_guard'`,
    );
    expect(result.rows).toEqual([{ lang: 'plpgsql' }]);
  });

  it('가드 함수는 public 스키마에 있고 search_path가 pg_catalog, public으로 고정돼 있다 (proconfig)', async () => {
    const result = await database.client.pool.query<{ schema: string; proconfig: string[] | null; prosecdef: boolean }>(
      `SELECT n.nspname AS schema, p.proconfig, p.prosecdef
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.proname = 'character_versions_guard'`,
    );
    expect(result.rows).toEqual([{ schema: 'public', proconfig: ['search_path=pg_catalog, public'], prosecdef: false }]);
  });

  it('트리거는 public.character_versions에 걸려 있고 public.character_versions_guard를 실행한다', async () => {
    const result = await database.client.pool.query<{ table_name: string; function_schema: string }>(
      `SELECT t.tgrelid::regclass::text AS table_name, pn.nspname AS function_schema
         FROM pg_trigger t
         JOIN pg_proc p ON p.oid = t.tgfoid
         JOIN pg_namespace pn ON pn.oid = p.pronamespace
        WHERE t.tgname = 'character_versions_guard' AND NOT t.tgisinternal`,
    );
    expect(result.rows).toEqual([{ table_name: 'character_versions', function_schema: 'public' }]);
  });

  it('다른 테이블에는 사용자 트리거가 없다', async () => {
    const result = await database.client.pool.query<{ table_name: string }>(
      `SELECT t.tgrelid::regclass::text AS table_name FROM pg_trigger t
        WHERE NOT t.tgisinternal AND t.tgrelid::regclass::text <> 'character_versions'`,
    );
    expect(result.rows).toEqual([]);
  });

  it('messages_session_parent_fk: (session_id, parent_id) -> messages(session_id, id) ON DELETE CASCADE, MATCH SIMPLE', async () => {
    const result = await database.client.pool.query<{ definition: string; confmatchtype: string; confdeltype: string; conkey: number }>(
      `SELECT pg_get_constraintdef(c.oid) AS definition, c.confmatchtype::text AS confmatchtype,
              c.confdeltype::text AS confdeltype, cardinality(c.conkey) AS conkey
         FROM pg_constraint c
        WHERE c.conname = 'messages_session_parent_fk' AND c.conrelid = 'messages'::regclass AND c.contype = 'f'`,
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.definition).toContain('FOREIGN KEY (session_id, parent_id) REFERENCES messages(session_id, id)');
    expect(result.rows[0]?.definition).toContain('ON DELETE CASCADE');
    // s: MATCH SIMPLE (parent_id가 NULL인 루트 메시지는 검사하지 않는다), c: cascade
    expect(result.rows[0]).toMatchObject({ confmatchtype: 's', confdeltype: 'c', conkey: 2 });
  });

  it('예전 단일 컬럼 FK(messages_parent_id_messages_id_fk)는 더 이상 없다', async () => {
    const result = await database.client.pool.query<{ conname: string }>(
      "SELECT conname FROM pg_constraint WHERE conname = 'messages_parent_id_messages_id_fk'",
    );
    expect(result.rows).toEqual([]);
  });

  it('blob_variants_distinct_check CHECK 제약이 있다', async () => {
    const result = await database.client.pool.query<{ definition: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c
        WHERE c.conname = 'blob_variants_distinct_check' AND c.conrelid = 'blob_variants'::regclass AND c.contype = 'c'`,
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.definition).toContain('blob_id <> variant_blob_id');
  });
});

describe('컬럼 형식', () => {
  it('임베딩 컬럼은 vector(1024)다', async () => {
    const result = await database.client.pool.query<{ table_name: string; column_name: string; type: string }>(
      `SELECT c.relname AS table_name, a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS type
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attname = 'embedding' AND NOT a.attisdropped
        ORDER BY c.relname`,
    );
    expect(result.rows).toEqual([
      { table_name: 'character_search', column_name: 'embedding', type: 'vector(1024)' },
      { table_name: 'lorebook_entries', column_name: 'embedding', type: 'vector(1024)' },
      { table_name: 'memory_chunks', column_name: 'embedding', type: 'vector(1024)' },
    ]);
  });

  it('outbox에는 created_at이 있고 id는 GENERATED ALWAYS identity다', async () => {
    const result = await database.client.pool.query<{ column_name: string; is_identity: string; identity_generation: string | null }>(
      `SELECT column_name, is_identity, identity_generation
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'outbox'
        ORDER BY ordinal_position`,
    );
    const byName = new Map(result.rows.map((row) => [row.column_name, row]));
    expect(byName.has('created_at')).toBe(true);
    expect(byName.get('id')).toMatchObject({ is_identity: 'YES', identity_generation: 'ALWAYS' });
  });
});

describe('외래 키 삭제 정책', () => {
  async function deleteRule(table: string, column: string): Promise<string> {
    const result = await database.client.pool.query<{ confdeltype: string }>(
      `SELECT c.confdeltype::text AS confdeltype
         FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f' AND c.conrelid = $1::regclass AND a.attname = $2`,
      [table, column],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error(`no foreign key on ${table}.${column}`);
    }
    return row.confdeltype;
  }

  // a: no action, r: restrict, c: cascade, n: set null
  it('순환 참조와 보호 대상은 설계의 정책을 따른다', async () => {
    expect(await deleteRule('characters', 'current_version_id')).toBe('n');
    expect(await deleteRule('chat_sessions', 'active_leaf_id')).toBe('n');
    expect(await deleteRule('chat_sessions', 'summary_watermark_id')).toBe('n');
    expect(await deleteRule('chat_sessions', 'persona_id')).toBe('n');
    expect(await deleteRule('character_assets', 'blob_id')).toBe('r');
    expect(await deleteRule('blob_variants', 'variant_blob_id')).toBe('r');
    expect(await deleteRule('image_generation_outputs', 'blob_id')).toBe('r');
    expect(await deleteRule('character_imports', 'original_blob_id')).toBe('r');
    expect(await deleteRule('messages', 'session_id')).toBe('c');
    expect(await deleteRule('messages', 'parent_id')).toBe('c');
    expect(await deleteRule('memory_facts', 'superseded_by')).toBe('n');
  });
});

describe('마이그레이션 재실행 (멱등)', () => {
  it('다시 적용해도 오류 없이 끝나고 아무것도 바뀌지 않는다', async () => {
    const before = await publicTables();

    await expect(runMigrations(database.client.db)).resolves.toBeUndefined();
    await expect(runMigrations(database.client.db)).resolves.toBeUndefined();

    expect(await publicTables()).toEqual(before);
    expect(await appliedMigrationCount()).toBe(5);
  });
});

describe('0003 personas soft delete (pg_attribute, pg_constraint)', () => {
  it('personas.deleted_at은 NULL을 허용하는 timestamptz이고 기본값이 없다', async () => {
    const result = await database.client.pool.query<{ data_type: string; is_nullable: string; column_default: string | null }>(
      `SELECT data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'personas' AND column_name = 'deleted_at'`,
    );
    expect(result.rows).toEqual([{ data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null }]);
  });

  it('personas_deleted_not_default_check는 삭제된 행이 기본일 수 없다는 CHECK 제약이다', async () => {
    const result = await database.client.pool.query<{ contype: string; definition: string }>(
      `SELECT contype::text AS contype, pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = 'personas'::regclass AND conname = 'personas_deleted_not_default_check'`,
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.contype).toBe('c');
    expect(result.rows[0]?.definition).toContain('deleted_at IS NULL');
    expect(result.rows[0]?.definition).toContain('NOT is_default');
  });
});

describe('0004 chat streaming (pg_catalog, AC19)', () => {
  async function constraintDefinition(table: string, name: string): Promise<string | undefined> {
    const result = await database.client.pool.query<{ definition: string }>(
      'SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2',
      [table, name],
    );
    return result.rows[0]?.definition;
  }

  it('idempotency_keys: (owner_id, key) 복합 기본키 (유일성 보장)', async () => {
    expect(await constraintDefinition('idempotency_keys', 'idempotency_keys_pk')).toBe('PRIMARY KEY (owner_id, key)');
  });

  it('idempotency_keys CHECK: 키 길이 8~128, request_hash는 소문자 sha256 hex', async () => {
    expect(await constraintDefinition('idempotency_keys', 'idempotency_keys_key_check')).toContain('char_length(key) >= 8');
    expect(await constraintDefinition('idempotency_keys', 'idempotency_keys_key_check')).toContain('char_length(key) <= 128');
    expect(await constraintDefinition('idempotency_keys', 'idempotency_keys_request_hash_check')).toContain("'^[0-9a-f]{64}$'");
  });

  it('idempotency_keys의 FK는 users, chat_sessions 둘뿐이고 모두 ON DELETE CASCADE다 (messages FK 없음)', async () => {
    const result = await database.client.pool.query<{ target: string; confdeltype: string }>(
      `SELECT confrelid::regclass::text AS target, confdeltype::text AS confdeltype
         FROM pg_constraint WHERE conrelid = 'idempotency_keys'::regclass AND contype = 'f' ORDER BY 1`,
    );
    expect(result.rows).toEqual([
      { target: 'chat_sessions', confdeltype: 'c' },
      { target: 'users', confdeltype: 'c' },
    ]);
  });

  it('idempotency_keys_session_id_idx: 세션 삭제 cascade용 전체 btree 인덱스', async () => {
    const definition = await indexDefinition('idempotency_keys_session_id_idx');
    expect(definition).toContain('USING btree (session_id)');
    expect(definition).not.toContain('WHERE');
  });

  it('messages.error_code: NULL 허용 text, 기본값 없음', async () => {
    const result = await database.client.pool.query<{ data_type: string; is_nullable: string; column_default: string | null }>(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'messages' AND column_name = 'error_code'`,
    );
    expect(result.rows).toEqual([{ data_type: 'text', is_nullable: 'YES', column_default: null }]);
  });

  it('messages CHECK: error_code 값 목록, error_code는 failed 상태에서만', async () => {
    const codes = await constraintDefinition('messages', 'messages_error_code_check');
    for (const code of ['ollama_unavailable', 'model_not_installed', 'timeout', 'interrupted', 'internal']) {
      expect(codes, code).toContain(`'${code}'`);
    }
    const status = await constraintDefinition('messages', 'messages_error_code_status_check');
    expect(status).toContain('error_code IS NULL');
    expect(status).toContain("status = 'failed'");
  });

  it('messages CHECK: finish_reason은 stop/length, finish_reason은 complete 상태에서만 (DB-1)', async () => {
    const values = await constraintDefinition('messages', 'messages_finish_reason_check');
    expect(values).toContain("'stop'");
    expect(values).toContain("'length'");
    const status = await constraintDefinition('messages', 'messages_finish_reason_status_check');
    expect(status).toContain('finish_reason IS NULL');
    expect(status).toContain("status = 'complete'");
    const validated = await database.client.pool.query<{ conname: string; convalidated: boolean }>(
      "SELECT conname, convalidated FROM pg_constraint WHERE conrelid = 'messages'::regclass AND conname LIKE 'messages\\_%check' ORDER BY conname",
    );
    expect(validated.rows.filter((row) => row.conname.includes('finish_reason') || row.conname.includes('error_code')).every((row) => row.convalidated)).toBe(true);
  });

  it('messages_streaming_idx: (id) WHERE status = streaming 부분 btree 인덱스', async () => {
    const definition = await indexDefinition('messages_streaming_idx');
    expect(definition).toContain('USING btree (id)');
    expect(definition).toContain("WHERE (status = 'streaming'::text)");
  });
});
