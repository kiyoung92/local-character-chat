import { existsSync } from 'node:fs';
import path from 'node:path';

import { TOKENIZER_MANIFEST, selectableChatProfile, tokenizerDirectory } from '@lcc/adapters';
import { createSessionRepository } from '@lcc/db';
import { FakeLlmProvider } from '@lcc/testing';
import { LOCAL_USER_ID, ModelProfileIdSchema, SessionIdSchema } from '@lcc/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildChatContext } from '../../src/chat-context/context-builder.js';
import { ApiDriver, resetChatData, settle, startChatDatabase } from '../chat-int-support.js';
import type { ChatDatabase } from '../chat-int-support.js';
import { appEstimator, capturedLogs, closeChatApp, createChatApp } from '../chat-support.js';
import type { CapturedLogs, ChatApp } from '../chat-support.js';
import { WORKSPACE_ROOT, loadRealModels } from '../support.js';

// AC21 측정: 전송 요청의 컨텍스트 구성(읽기 + 조립)이 긴 기록에서 얼마나 걸리는가.
// - 활성 경로 2,000개와 10,000개 메시지 대화에서 측정 전송 25회 (워밍업 3회 제외)
// - 값은 두 가지로 모은다: (a) 서비스가 'generation finished' 로그에 남긴 contextReadMs + contextBuildMs (정수 ms),
//   (b) 같은 두 호출(getChatContextSource + buildChatContext)을 직접 잰 고해상도 시간
// - 휴리스틱 추정기(토크나이저 캐시 없음)와, 캐시가 있으면 실제 Qwen3 토크나이저 두 가지를 잰다
// - 단언은 넉넉한 상한(5초)뿐이다. p95가 200 ms를 넘으면 경고만 남기고 코드를 바꾸지 않는다 (결과는 보고서에 숫자로 남긴다)

const WARMUP_SENDS = 3;
const MEASURED_SENDS = 25;
const GENERIC_BOUND_MS = 5000;
const AC21_THRESHOLD_MS = 200;
const HISTORY_SIZES = [2000, 10_000] as const;

const ENTRY = TOKENIZER_MANIFEST.find((entry) => entry.repo === 'Qwen/Qwen3-8B');
const CACHE_DIR = path.join(WORKSPACE_ROOT, '.cache', 'tokenizers');
const CACHE_PRESENT = ENTRY?.files.every((file) => existsSync(path.join(tokenizerDirectory(CACHE_DIR, ENTRY), file.name))) ?? false;

function percentile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index] ?? Number.NaN;
}

function stats(values: readonly number[]): { readonly min: number; readonly median: number; readonly p95: number; readonly max: number } {
  return {
    min: Math.min(...values),
    median: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    max: Math.max(...values),
  };
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

describe.each([
  { label: 'heuristic', env: {}, enabled: true },
  { label: 'qwen3-tokenizer', env: { TOKENIZER_CACHE_DIR: CACHE_DIR }, enabled: CACHE_PRESENT },
])('컨텍스트 구성 시간 ($label 추정기)', ({ label, env, enabled }) => {
  let database: ChatDatabase;
  let logs: CapturedLogs;
  let chatApp: ChatApp;
  let api: ApiDriver;

  beforeAll(async () => {
    if (!enabled) {
      return;
    }
    database = await startChatDatabase();
    logs = capturedLogs();
    chatApp = await createChatApp({
      databaseUrl: database.postgres.url,
      llm: new FakeLlmProvider({ defaultScript: { tokens: ['응답'] } }),
      logger: logs.logger,
      env,
    });
    api = new ApiDriver(chatApp);
  }, 180_000);

  afterAll(async () => {
    if (!enabled) {
      return;
    }
    await closeChatApp(chatApp);
    await database.stop();
  });

  for (const size of HISTORY_SIZES) {
    it.skipIf(!enabled)(`활성 경로 ${String(size)}개 메시지: 전송 ${String(MEASURED_SENDS)}회의 읽기+조립 p95`, async () => {
      await resetChatData(database.seed);
      const character = await api.createCharacter('예시 캐릭터', { greeting: '', alternateGreetings: [] });
      const session = await api.createSession(character);
      // 부모 링크가 올바른 선형 사슬을 한 문장으로 넣는다 (user/assistant 번갈아, 한 메시지 약 100자)
      await database.seed.pool.query(
        `INSERT INTO messages (id, session_id, parent_id, role, status, content, created_at)
         SELECT linked.id, $1::uuid, linked.parent_id,
                CASE WHEN linked.n % 2 = 1 THEN 'user' ELSE 'assistant' END,
                'complete',
                '예시 메시지 ' || linked.n::text || ' ' || repeat('가나다 hello ', 8),
                timestamptz '2026-01-01T00:00:00Z' + linked.n * interval '1 millisecond'
         FROM (
           SELECT n, id, lag(id) OVER (ORDER BY n) AS parent_id
           FROM (SELECT n, gen_random_uuid() AS id FROM generate_series(1, $2::int) AS n) AS chain
         ) AS linked`,
        [session.id, size],
      );
      await database.seed.pool.query(
        `UPDATE chat_sessions SET active_leaf_id = (SELECT id FROM messages WHERE session_id = $1 ORDER BY created_at DESC LIMIT 1) WHERE id = $1`,
        [session.id],
      );
      const sessions = createSessionRepository(database.seed.db);
      const estimator = appEstimator(chatApp);
      const models = await loadRealModels();
      const profile = selectableChatProfile(models, ModelProfileIdSchema.parse('qwen3-8b'), 'chat');
      if (profile === undefined) {
        throw new Error('profile missing');
      }
      logs.lines.length = 0;

      const directReadMs: number[] = [];
      const directBuildMs: number[] = [];
      for (let index = 0; index < WARMUP_SENDS + MEASURED_SENDS; index += 1) {
        // (b) 직접 측정: 서비스가 하는 두 호출을 같은 입력으로 한 번 더 잰다 (이 호출은 쓰기가 없다)
        const readStartedAt = performance.now();
        const source = await sessions.getChatContextSource(LOCAL_USER_ID, SessionIdSchema.parse(session.id));
        const readMs = performance.now() - readStartedAt;
        if (!source.ok) {
          throw new Error('source missing');
        }
        const buildStartedAt = performance.now();
        const built = buildChatContext({
          characterName: source.value.character.name,
          version: source.value.characterVersion,
          persona: source.value.persona,
          profile,
          history: source.value.activePath,
          latestUserMessage: `측정 질문 ${String(index)}`,
          estimator,
        });
        const buildMs = performance.now() - buildStartedAt;
        expect(built.ok).toBe(true);
        if (index >= WARMUP_SENDS) {
          directReadMs.push(readMs);
          directBuildMs.push(buildMs);
        }
        // (a) 서비스 경로: 실제 전송 (생성이 끝나야 다음 전송이 409가 되지 않는다)
        await api.sendOk(session.id, `측정 질문 ${String(index)}`);
        await settle(chatApp);
      }

      const finished = logs.lines.filter((line) => line['msg'] === 'generation finished').slice(WARMUP_SENDS);
      expect(finished).toHaveLength(MEASURED_SENDS);
      const loggedTotal = finished.map((line) => Number(line['contextReadMs']) + Number(line['contextBuildMs']));
      const directTotal = directReadMs.map((read, index) => read + (directBuildMs[index] ?? 0));
      const loggedStats = stats(loggedTotal);
      const directStats = stats(directTotal);
      const readStats = stats(directReadMs);
      const buildStats = stats(directBuildMs);
      const included = finished.map((line) => Number(line['includedCount']));

      console.info(
        `AC21 [${label}] history=${String(size)} sends=${String(MEASURED_SENDS)} ` +
          `logged(read+build) p95=${String(round(loggedStats.p95))}ms median=${String(round(loggedStats.median))}ms max=${String(round(loggedStats.max))}ms | ` +
          `direct(read+build) p95=${String(round(directStats.p95))}ms median=${String(round(directStats.median))}ms max=${String(round(directStats.max))}ms | ` +
          `read p95=${String(round(readStats.p95))}ms build p95=${String(round(buildStats.p95))}ms | includedCount(min..max)=${String(Math.min(...included))}..${String(Math.max(...included))}`,
      );
      if (loggedStats.p95 > AC21_THRESHOLD_MS || directStats.p95 > AC21_THRESHOLD_MS) {
        console.warn(`AC21 THRESHOLD EXCEEDED [${label}] history=${String(size)}: p95 > ${String(AC21_THRESHOLD_MS)} ms (report to owner; no production change here)`);
      }

      expect(loggedStats.p95).toBeLessThan(GENERIC_BOUND_MS);
      expect(directStats.p95).toBeLessThan(GENERIC_BOUND_MS);
      // 컨텍스트에는 일부 기록만 들어간다 (전체 경로가 아니라 예산 안의 연속 구간)
      expect(Math.max(...included)).toBeLessThan(size);
    }, 300_000);
  }
});
