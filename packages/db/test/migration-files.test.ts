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

  it('0000, 0001, 0002 세 건이 순서대로 있고 idx가 0부터 이어진다', () => {
    expect(entries.map((entry) => entry.tag)).toEqual(['0000_extensions', '0001_init', '0002_character_versions_guard']);
    expect(entries.map((entry) => entry.idx)).toEqual([0, 1, 2]);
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

  it('0001 스냅샷에는 characters_current_version_id_idx가 있고 0002 스냅샷에도 그대로 유지된다', () => {
    for (const prefix of ['0001', '0002']) {
      const snapshot = readJson(path.join(META_DIR, `${prefix}_snapshot.json`));
      const serialized = JSON.stringify(snapshot);
      expect(serialized, prefix).toContain('characters_current_version_id_idx');
    }
  });
});

describe('0001_init.sql', () => {
  it('characters.current_version_id에 btree 인덱스를 만든다', () => {
    expect(readSql('0001_init')).toMatch(
      /CREATE INDEX "characters_current_version_id_idx" ON "characters" USING btree \("current_version_id"\)/,
    );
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
