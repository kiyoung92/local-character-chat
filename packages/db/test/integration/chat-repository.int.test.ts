import { createHash, randomUUID } from 'node:crypto';

import { MessageIdSchema, ModelProfileIdSchema, SessionIdSchema, UserIdSchema, newMessageId } from '@lcc/shared';
import type { MessageId, SessionId, UserId } from '@lcc/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createChatRepository, createDbClient, createSessionRepository } from '../../src/index.js';
import type { ChatRepository, SendMessageData, SendMessageOutcome } from '../../src/index.js';
import * as schema from '../../src/schema/index.js';
import {
  countRows,
  insertCharacter,
  insertMessage,
  insertSession,
  insertSessionFixture,
  insertUser,
  insertVersion,
  interceptPoolQueries,
  resetData,
  startMigratedDatabase,
  waitForLockWaiter,
} from './support.js';
import type { SessionFixture, TestDatabase } from './support.js';

// 채팅 전송·생성 결과 저장소 통합 테스트 (M1 I6a, AC1/AC3/AC4/AC7/AC8/AC16):
// 전송 트랜잭션의 쓰기, 롤백, 멱등 재응답/재사용, 20개 동시 동일 요청, 서로 다른 키 동시 요청, 같은 키·다른 대화 동시 요청,
// 리프 재검증(풀 프록시 주입), 오래된 streaming 리프 정리, 완료/실패 가드 갱신, 부팅 정리, 잠금 순서

let database: TestDatabase;
let chat: ChatRepository;

const QWEN = ModelProfileIdSchema.parse('qwen3-8b');

function pool(): pg.Pool {
  return database.client.pool;
}

beforeAll(async () => {
  database = await startMigratedDatabase();
  chat = createChatRepository(database.client.db);
});

afterAll(async () => {
  await database.stop();
});

beforeEach(async () => {
  await resetData(pool());
});

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function asSession(fixture: SessionFixture): SessionId {
  // 테스트 헬퍼가 만든 UUID 문자열을 브랜드 ID로 쓴다 (검증은 zod가 한다)
  return SessionIdSchema.parse(fixture.sessionId);
}

function asOwner(fixture: SessionFixture): UserId {
  return UserIdSchema.parse(fixture.userId);
}

interface SendOptions {
  readonly key?: string;
  readonly content?: string;
  readonly hash?: string;
  readonly expectedLeafId?: MessageId | null;
  readonly expectedModelProfileId?: typeof QWEN;
  readonly userMessageId?: MessageId;
  readonly assistantMessageId?: MessageId;
}

function sendData(fixture: SessionFixture, options: SendOptions = {}): SendMessageData {
  const content = options.content ?? '  예시 메시지  ';
  return {
    sessionId: asSession(fixture),
    idempotencyKey: options.key ?? 'example-key-0001',
    requestHash: options.hash ?? sha(`${fixture.sessionId}:${content}`),
    content,
    userMessageId: options.userMessageId ?? newMessageId(),
    assistantMessageId: options.assistantMessageId ?? newMessageId(),
    expectedLeafId: options.expectedLeafId === undefined ? null : options.expectedLeafId,
    expectedModelProfileId: options.expectedModelProfileId ?? QWEN,
  };
}

const NEVER_LIVE = (): boolean => false;
const ALWAYS_LIVE = (): boolean => true;

async function leafOf(sessionId: string): Promise<MessageId | null> {
  const result = await pool().query<{ active_leaf_id: string | null }>('SELECT active_leaf_id FROM chat_sessions WHERE id = $1', [sessionId]);
  const leaf = result.rows[0]?.active_leaf_id;
  return leaf === undefined || leaf === null ? null : MessageIdSchema.parse(leaf);
}

interface MessageRow {
  readonly id: string;
  readonly parent_id: string | null;
  readonly role: string;
  readonly content: string;
  readonly status: string;
  readonly model_profile_id: string | null;
  readonly prompt_tokens: number | null;
  readonly completion_tokens: number | null;
  readonly finish_reason: string | null;
  readonly error_code: string | null;
}

async function messageRows(sessionId: string): Promise<readonly MessageRow[]> {
  const result = await pool().query<MessageRow>(
    `SELECT id, parent_id, role, content, status, model_profile_id, prompt_tokens, completion_tokens, finish_reason, error_code
       FROM messages WHERE session_id = $1 ORDER BY id`,
    [sessionId],
  );
  return result.rows;
}

async function messageRow(id: string): Promise<MessageRow> {
  const result = await pool().query<MessageRow>(
    `SELECT id, parent_id, role, content, status, model_profile_id, prompt_tokens, completion_tokens, finish_reason, error_code
       FROM messages WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('message row missing');
  }
  return row;
}

async function createdIds(fixture: SessionFixture, options: SendOptions = {}): Promise<{ readonly user: MessageId; readonly assistant: MessageId }> {
  const data = sendData(fixture, options);
  const outcome = await chat.sendMessage(asOwner(fixture), data, NEVER_LIVE);
  if (outcome.kind !== 'created') {
    throw new Error(`expected created, got ${outcome.kind}`);
  }
  return { user: outcome.ids.userMessageId, assistant: outcome.ids.assistantMessageId };
}

async function totalRows(): Promise<{ readonly messages: number; readonly keys: number }> {
  return { messages: await countRows(pool(), 'messages'), keys: await countRows(pool(), 'idempotency_keys') };
}

// 넓은 풀(동시 호출 수 이상의 연결)에서 저장소를 만든다 (session-repository.int.test.ts와 같은 이유)
async function withWideChat<T>(connections: number, run: (repository: ChatRepository, widePool: pg.Pool) => Promise<T>): Promise<T> {
  const wide = createDbClient(database.postgres.url, {
    max: connections,
    connectionTimeoutMillis: 15_000,
    applicationName: 'lcc-db-test-wide',
  });
  try {
    return await run(createChatRepository(wide.db), wide.pool);
  } finally {
    await wide.close();
  }
}

describe('sendMessage: 한 트랜잭션의 쓰기 (AC1)', () => {
  it('빈 대화(리프 없음): user(complete, 원문 그대로, parent NULL) + assistant(streaming, 빈 내용, 대화 모델) + 리프 + last_active_at + 멱등 행', async () => {
    const fixture = await insertSessionFixture(pool());
    await pool().query("UPDATE chat_sessions SET last_active_at = '2020-01-01T00:00:00Z' WHERE id = $1", [fixture.sessionId]);
    const data = sendData(fixture, { content: '  앞뒤 공백과\n개행을 유지한다  ' });

    const outcome = await chat.sendMessage(asOwner(fixture), data, NEVER_LIVE);

    expect(outcome).toEqual({ kind: 'created', ids: { userMessageId: data.userMessageId, assistantMessageId: data.assistantMessageId } });
    const rows = await messageRows(fixture.sessionId);
    expect(rows).toHaveLength(2);
    const user = rows.find((row) => row.id === data.userMessageId);
    const assistant = rows.find((row) => row.id === data.assistantMessageId);
    expect(user).toMatchObject({
      parent_id: null,
      role: 'user',
      content: '  앞뒤 공백과\n개행을 유지한다  ',
      status: 'complete',
      model_profile_id: null,
      error_code: null,
    });
    expect(assistant).toMatchObject({
      parent_id: data.userMessageId,
      role: 'assistant',
      content: '',
      status: 'streaming',
      model_profile_id: 'qwen3-8b',
      finish_reason: null,
      error_code: null,
    });
    expect(await leafOf(fixture.sessionId)).toBe(data.assistantMessageId);
    const session = await pool().query<{ advanced: boolean }>('SELECT last_active_at > $2::timestamptz AS advanced FROM chat_sessions WHERE id = $1', [
      fixture.sessionId,
      '2020-01-01T00:00:00Z',
    ]);
    expect(session.rows[0]?.advanced).toBe(true);
    const key = await pool().query('SELECT owner_id, key, session_id, request_hash, user_message_id, assistant_message_id FROM idempotency_keys');
    expect(key.rows).toEqual([
      {
        owner_id: fixture.userId,
        key: data.idempotencyKey,
        session_id: fixture.sessionId,
        request_hash: data.requestHash,
        user_message_id: data.userMessageId,
        assistant_message_id: data.assistantMessageId,
      },
    ]);
  });

  it('이전 리프가 있으면 user 메시지의 부모는 그 리프다 (완료된 이전 응답 뒤에 이어 붙는다)', async () => {
    const fixture = await insertSessionFixture(pool());
    const first = await createdIds(fixture, { key: 'example-key-0001' });
    expect(await chat.completeGeneration({ sessionId: asSession(fixture), assistantMessageId: first.assistant, content: '응답 1', promptTokens: 3, completionTokens: 2, finishReason: 'stop' })).toBe(true);

    const second = await createdIds(fixture, { key: 'example-key-0002', expectedLeafId: first.assistant, content: '두 번째' });

    expect((await messageRow(second.user)).parent_id).toBe(first.assistant);
    expect((await messageRow(second.assistant)).parent_id).toBe(second.user);
    expect(await leafOf(fixture.sessionId)).toBe(second.assistant);
    expect(await countRows(pool(), 'messages', `session_id = '${fixture.sessionId}'`)).toBe(4);
  });

  it('user 메시지 ID가 assistant보다 먼저(UUIDv7 순서)라 시간 순서가 유지된다', async () => {
    const fixture = await insertSessionFixture(pool());
    const ids = await createdIds(fixture);

    const result = await pool().query<{ id: string }>('SELECT id FROM messages WHERE session_id = $1 ORDER BY id', [fixture.sessionId]);

    expect(result.rows.map((row) => row.id)).toEqual([ids.user, ids.assistant]);
  });

  it('findIdempotency는 저장된 키를 소유자 범위에서 돌려주고 다른 소유자·없는 키는 undefined다', async () => {
    const fixture = await insertSessionFixture(pool());
    const data = sendData(fixture);
    await chat.sendMessage(asOwner(fixture), data, NEVER_LIVE);
    const stranger = UserIdSchema.parse(await insertUser(pool(), 'example-other'));

    expect(await chat.findIdempotency(asOwner(fixture), data.idempotencyKey)).toEqual({
      sessionId: data.sessionId,
      requestHash: data.requestHash,
      userMessageId: data.userMessageId,
      assistantMessageId: data.assistantMessageId,
    });
    expect(await chat.findIdempotency(stranger, data.idempotencyKey)).toBeUndefined();
    expect(await chat.findIdempotency(asOwner(fixture), 'example-key-missing')).toBeUndefined();
  });
});

describe('sendMessage: 실패 주입 시 롤백 (AC1)', () => {
  function failingChat(matcher: RegExp, occurrence = 1): ChatRepository {
    let seen = 0;
    const proxied = interceptPoolQueries(pool(), (sql) => {
      if (matcher.test(sql)) {
        seen += 1;
        if (seen === occurrence) {
          throw new Error('injected failure');
        }
      }
    });
    return createChatRepository(drizzle({ client: proxied, schema }));
  }

  async function expectNothingWritten(fixture: SessionFixture): Promise<void> {
    expect(await totalRows()).toEqual({ messages: 0, keys: 0 });
    expect(await leafOf(fixture.sessionId)).toBeNull();
    const session = await pool().query<{ last_active_at: Date | null }>('SELECT last_active_at FROM chat_sessions WHERE id = $1', [fixture.sessionId]);
    expect(session.rows[0]?.last_active_at).toEqual(new Date('2020-01-01T00:00:00Z'));
  }

  async function prepared(): Promise<SessionFixture> {
    const fixture = await insertSessionFixture(pool());
    await pool().query("UPDATE chat_sessions SET last_active_at = '2020-01-01T00:00:00Z' WHERE id = $1", [fixture.sessionId]);
    return fixture;
  }

  it('두 번째 메시지(assistant) INSERT가 실패하면 세 테이블 모두 쓰기가 없다', async () => {
    const fixture = await prepared();
    const repository = failingChat(/insert into "messages"/i, 2);

    await expect(repository.sendMessage(asOwner(fixture), sendData(fixture), NEVER_LIVE)).rejects.toThrow();

    await expectNothingWritten(fixture);
  });

  it('첫 번째 메시지 INSERT가 실패하면 (이미 삽입된 멱등 행까지) 롤백된다', async () => {
    const fixture = await prepared();
    const repository = failingChat(/insert into "messages"/i, 1);

    await expect(repository.sendMessage(asOwner(fixture), sendData(fixture), NEVER_LIVE)).rejects.toThrow();

    await expectNothingWritten(fixture);
  });

  it('리프 UPDATE가 실패하면 두 메시지와 멱등 행이 모두 롤백된다', async () => {
    const fixture = await prepared();
    const repository = failingChat(/update "chat_sessions"/i, 1);

    await expect(repository.sendMessage(asOwner(fixture), sendData(fixture), NEVER_LIVE)).rejects.toThrow();

    await expectNothingWritten(fixture);
  });

  it('실패 뒤 같은 키로 다시 보내면 정상 생성된다 (키가 소비되지 않았다)', async () => {
    const fixture = await prepared();
    const repository = failingChat(/insert into "messages"/i, 2);
    const data = sendData(fixture);
    await expect(repository.sendMessage(asOwner(fixture), data, NEVER_LIVE)).rejects.toThrow();

    const retry = await chat.sendMessage(asOwner(fixture), sendData(fixture), NEVER_LIVE);

    expect(retry.kind).toBe('created');
    expect(await totalRows()).toEqual({ messages: 2, keys: 1 });
  });

  it('실패한 트랜잭션이 연결을 열어 둔 채 남지 않는다 (idle in transaction 없음)', async () => {
    const fixture = await prepared();
    const repository = failingChat(/insert into "messages"/i, 2);
    await expect(repository.sendMessage(asOwner(fixture), sendData(fixture), NEVER_LIVE)).rejects.toThrow();

    const open = await pool().query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'",
    );

    expect(open.rows[0]?.count).toBe('0');
  });
});

describe('sendMessage: 멱등 재응답과 키 재사용 (AC3, AC4)', () => {
  it('같은 키·같은 대화·같은 해시는 replayed로 저장된 ID를 돌려주고 새 행을 만들지 않는다', async () => {
    const fixture = await insertSessionFixture(pool());
    const first = sendData(fixture);
    await chat.sendMessage(asOwner(fixture), first, NEVER_LIVE);
    const before = await totalRows();

    const again = await chat.sendMessage(asOwner(fixture), sendData(fixture, { hash: first.requestHash }), NEVER_LIVE);

    expect(again).toEqual({ kind: 'replayed', ids: { userMessageId: first.userMessageId, assistantMessageId: first.assistantMessageId } });
    expect(await totalRows()).toEqual(before);
  });

  it('응답 생성 중(streaming, 살아 있음)이어도 같은 키는 409가 아니라 replayed다 (멱등 조회가 리프 검사보다 먼저)', async () => {
    const fixture = await insertSessionFixture(pool());
    const first = sendData(fixture);
    await chat.sendMessage(asOwner(fixture), first, NEVER_LIVE);

    const again = await chat.sendMessage(asOwner(fixture), sendData(fixture, { hash: first.requestHash }), ALWAYS_LIVE);

    expect(again.kind).toBe('replayed');
  });

  it('같은 키·같은 대화·다른 해시(내용이 다름)는 key_reused이고 쓰기가 없다', async () => {
    const fixture = await insertSessionFixture(pool());
    await chat.sendMessage(asOwner(fixture), sendData(fixture), NEVER_LIVE);
    const before = await totalRows();

    const outcome = await chat.sendMessage(asOwner(fixture), sendData(fixture, { content: '다른 내용', hash: sha('다른 해시') }), NEVER_LIVE);

    expect(outcome).toEqual({ kind: 'key_reused' });
    expect(await totalRows()).toEqual(before);
  });

  it('같은 키·다른 대화(같은 소유자)는 해시가 같아도 key_reused이고 쓰기가 없다', async () => {
    const first = await insertSessionFixture(pool());
    const characterId = await insertCharacter(pool(), first.userId, 'second');
    const versionId = await insertVersion(pool(), characterId);
    const otherSessionId = await insertSession(pool(), first.userId, characterId, versionId);
    const other: SessionFixture = { userId: first.userId, characterId, versionId, sessionId: otherSessionId };
    const original = sendData(first);
    await chat.sendMessage(asOwner(first), original, NEVER_LIVE);
    const before = await totalRows();

    const outcome = await chat.sendMessage(asOwner(other), sendData(other, { hash: original.requestHash }), NEVER_LIVE);

    expect(outcome).toEqual({ kind: 'key_reused' });
    expect(await totalRows()).toEqual(before);
    expect(await countRows(pool(), 'messages', `session_id = '${otherSessionId}'`)).toBe(0);
  });

  it('같은 키라도 소유자가 다르면 서로 영향이 없다 (키는 소유자 범위)', async () => {
    const first = await insertSessionFixture(pool());
    const second = await insertSessionFixture(pool());

    const a = await chat.sendMessage(asOwner(first), sendData(first), NEVER_LIVE);
    const b = await chat.sendMessage(asOwner(second), sendData(second), NEVER_LIVE);

    expect([a.kind, b.kind]).toEqual(['created', 'created']);
    expect(await countRows(pool(), 'idempotency_keys')).toBe(2);
  });
});

describe('sendMessage: 보이지 않는 대화 (AC6)', () => {
  it('없는 대화, 삭제된 대화, 삭제된 캐릭터의 대화, 다른 소유자의 대화는 not_found이고 쓰기가 없다', async () => {
    const owned = await insertSessionFixture(pool());
    const removed = await insertSessionFixture(pool());
    await pool().query('UPDATE chat_sessions SET deleted_at = now() WHERE id = $1', [removed.sessionId]);
    const orphaned = await insertSessionFixture(pool());
    await pool().query('UPDATE characters SET deleted_at = now() WHERE id = $1', [orphaned.characterId]);
    const stranger = UserIdSchema.parse(await insertUser(pool(), 'example-other'));

    const outcomes: SendMessageOutcome[] = [
      await chat.sendMessage(asOwner(owned), { ...sendData(owned), sessionId: SessionIdSchema.parse(randomUUID()) }, NEVER_LIVE),
      await chat.sendMessage(asOwner(removed), sendData(removed, { key: 'example-key-0002' }), NEVER_LIVE),
      await chat.sendMessage(asOwner(orphaned), sendData(orphaned, { key: 'example-key-0003' }), NEVER_LIVE),
      await chat.sendMessage(stranger, sendData(owned, { key: 'example-key-0004' }), NEVER_LIVE),
    ];

    expect(outcomes).toEqual([{ kind: 'not_found' }, { kind: 'not_found' }, { kind: 'not_found' }, { kind: 'not_found' }]);
    expect(await totalRows()).toEqual({ messages: 0, keys: 0 });
  });
});

describe('sendMessage: 생성 중 대화와 오래된 streaming 리프 (AC7, AC16)', () => {
  it('리프가 streaming이고 살아 있으면 generation_in_progress이며 쓰기가 없다', async () => {
    const fixture = await insertSessionFixture(pool());
    const first = await createdIds(fixture, { key: 'example-key-0001' });
    const before = await totalRows();

    const outcome = await chat.sendMessage(asOwner(fixture), sendData(fixture, { key: 'example-key-0002', expectedLeafId: first.assistant }), (id) => id === first.assistant);

    expect(outcome).toEqual({ kind: 'generation_in_progress' });
    expect(await totalRows()).toEqual(before);
    expect((await messageRow(first.assistant)).status).toBe('streaming');
  });

  it('주인 없는 streaming 리프는 이 트랜잭션 안에서 failed(interrupted)로 정리되고 새 전송이 생성된다 (영구 409 없음)', async () => {
    const fixture = await insertSessionFixture(pool());
    const stale = await createdIds(fixture, { key: 'example-key-0001' });

    const outcome = await chat.sendMessage(asOwner(fixture), sendData(fixture, { key: 'example-key-0002', expectedLeafId: stale.assistant }), NEVER_LIVE);

    expect(outcome.kind).toBe('created');
    expect(await messageRow(stale.assistant)).toMatchObject({ status: 'failed', error_code: 'interrupted', content: '' });
    if (outcome.kind === 'created') {
      expect((await messageRow(outcome.ids.userMessageId)).parent_id).toBe(stale.assistant);
    }
  });

  it('정리는 부분 내용을 건드리지 않는다 (content 유지)', async () => {
    const fixture = await insertSessionFixture(pool());
    const stale = await createdIds(fixture, { key: 'example-key-0001' });
    await pool().query("UPDATE messages SET content = '저장된 부분' WHERE id = $1", [stale.assistant]);

    await chat.sendMessage(asOwner(fixture), sendData(fixture, { key: 'example-key-0002', expectedLeafId: stale.assistant }), NEVER_LIVE);

    expect(await messageRow(stale.assistant)).toMatchObject({ status: 'failed', content: '저장된 부분', error_code: 'interrupted' });
  });

  it('정리 뒤 컨텍스트 스냅샷과 리프가 다르면 leaf_changed이고 정리만 커밋된다', async () => {
    const fixture = await insertSessionFixture(pool());
    const stale = await createdIds(fixture, { key: 'example-key-0001' });
    const before = await totalRows();

    // expectedLeafId가 null(오래된 스냅샷)인데 실제 리프는 stale.assistant
    const outcome = await chat.sendMessage(asOwner(fixture), sendData(fixture, { key: 'example-key-0002', expectedLeafId: null }), NEVER_LIVE);

    expect(outcome).toEqual({ kind: 'leaf_changed' });
    expect((await messageRow(stale.assistant)).status).toBe('failed');
    expect(await totalRows()).toEqual(before);
    expect(await leafOf(fixture.sessionId)).toBe(stale.assistant);
  });
});

describe('sendMessage: 리프·모델 재검증 (AC8)', () => {
  it('컨텍스트를 읽은 뒤 전송 트랜잭션 전에 다른 연결이 활성 리프를 바꾸면 leaf_changed이고 오래된 부모 아래에 삽입하지 않는다 (풀 프록시 주입)', async () => {
    const fixture = await insertSessionFixture(pool());
    const earlier = MessageIdSchema.parse(await insertMessage(pool(), fixture.sessionId, { role: 'assistant', content: '이전 응답' }));
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [fixture.sessionId, earlier]);
    const rival = MessageIdSchema.parse(await insertMessage(pool(), fixture.sessionId, { parentId: earlier, role: 'user', content: '다른 곳에서 보낸 메시지' }));
    let injected = 0;
    const proxied = interceptPoolQueries(pool(), async (sql) => {
      // 전송 트랜잭션의 첫 문장(대화 행 잠금) 직전에 다른 연결이 리프를 옮긴다
      if (/for no key update/i.test(sql) && injected === 0) {
        injected += 1;
        await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [fixture.sessionId, rival]);
      }
    });
    const repository = createChatRepository(drizzle({ client: proxied, schema }));

    const outcome = await repository.sendMessage(asOwner(fixture), sendData(fixture, { expectedLeafId: earlier }), NEVER_LIVE);

    expect(injected).toBe(1);
    expect(outcome).toEqual({ kind: 'leaf_changed' });
    expect(await totalRows()).toEqual({ messages: 2, keys: 0 });
    expect(await leafOf(fixture.sessionId)).toBe(rival);
  });

  it('같은 방식으로 모델 프로필이 바뀌어도 leaf_changed다', async () => {
    const fixture = await insertSessionFixture(pool());
    let injected = 0;
    const proxied = interceptPoolQueries(pool(), async (sql) => {
      if (/for no key update/i.test(sql) && injected === 0) {
        injected += 1;
        await pool().query("UPDATE chat_sessions SET model_profile_id = 'mistral-nemo-12b' WHERE id = $1", [fixture.sessionId]);
      }
    });
    const repository = createChatRepository(drizzle({ client: proxied, schema }));

    const outcome = await repository.sendMessage(asOwner(fixture), sendData(fixture), NEVER_LIVE);

    expect(outcome).toEqual({ kind: 'leaf_changed' });
    expect(await totalRows()).toEqual({ messages: 0, keys: 0 });
  });

  it('다른 전송이 먼저 커밋된 뒤 오래된 스냅샷(expectedLeafId null)으로 온 전송은 leaf_changed다', async () => {
    const fixture = await insertSessionFixture(pool());
    const first = await createdIds(fixture, { key: 'example-key-0001' });
    await chat.completeGeneration({ sessionId: asSession(fixture), assistantMessageId: first.assistant, content: '응답', promptTokens: 1, completionTokens: 1, finishReason: 'stop' });
    const before = await totalRows();

    const outcome = await chat.sendMessage(asOwner(fixture), sendData(fixture, { key: 'example-key-0002', expectedLeafId: null }), NEVER_LIVE);

    expect(outcome).toEqual({ kind: 'leaf_changed' });
    expect(await totalRows()).toEqual(before);
  });
});

describe('sendMessage: 동시성 (AC3, AC4, AC7)', () => {
  it('같은 키·같은 요청 20개를 동시에 보내면 하나만 created이고 나머지 19개는 같은 ID의 replayed다 (5xx·데드락 없음)', async () => {
    const fixture = await insertSessionFixture(pool());
    const content = '동시에 20번 보낸 메시지';
    const hash = sha(content);

    const settled = await withWideChat(25, (repository) =>
      Promise.allSettled(
        Array.from({ length: 20 }, () => repository.sendMessage(asOwner(fixture), sendData(fixture, { key: 'example-key-0001', content, hash }), NEVER_LIVE)),
      ),
    );

    const rejected = settled.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []));
    expect(rejected).toEqual([]);
    const outcomes = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(outcomes.filter((outcome) => outcome.kind === 'created')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.kind === 'replayed')).toHaveLength(19);
    const created = outcomes.find((outcome) => outcome.kind === 'created');
    const ids = created?.kind === 'created' ? created.ids : undefined;
    for (const outcome of outcomes) {
      if (outcome.kind === 'replayed') {
        expect(outcome.ids).toEqual(ids);
      }
    }
    expect(await totalRows()).toEqual({ messages: 2, keys: 1 });
    expect(await leafOf(fixture.sessionId)).toBe(ids?.assistantMessageId);
  });

  it('서로 다른 키 두 개를 동시에 보내면 하나는 created, 하나는 generation_in_progress다 (5xx·데드락 없음, 5회 반복)', async () => {
    for (let round = 0; round < 5; round += 1) {
      const fixture = await insertSessionFixture(pool());
      // 서비스처럼 트랜잭션 전에 assistant ID를 "살아 있음"으로 예약한다
      const live = new Set<string>();
      const isLive = (id: MessageId): boolean => live.has(id);
      const requests = ['example-key-aaaa', 'example-key-bbbb'].map((key) => {
        const data = sendData(fixture, { key, content: `메시지 ${key}` });
        live.add(data.assistantMessageId);
        return data;
      });

      const settled = await withWideChat(4, (repository) =>
        Promise.allSettled(requests.map((data) => repository.sendMessage(asOwner(fixture), data, isLive))),
      );

      const rejected = settled.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []));
      expect(rejected, `round ${String(round)}`).toEqual([]);
      const kinds = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value.kind] : [])).sort();
      expect(kinds, `round ${String(round)}`).toEqual(['created', 'generation_in_progress']);
      expect(await countRows(pool(), 'messages', `session_id = '${fixture.sessionId}'`)).toBe(2);
      expect(await countRows(pool(), 'idempotency_keys', `session_id = '${fixture.sessionId}'`)).toBe(1);
    }
  });

  it('같은 키를 서로 다른 대화에 동시에 보내면 하나만 created이고 다른 하나는 key_reused다 (ON CONFLICT 경로, 쓰기는 이긴 쪽만)', async () => {
    const first = await insertSessionFixture(pool());
    const characterId = await insertCharacter(pool(), first.userId, 'second');
    const versionId = await insertVersion(pool(), characterId);
    const second: SessionFixture = { userId: first.userId, characterId, versionId, sessionId: await insertSession(pool(), first.userId, characterId, versionId) };
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let paused = false;
    // 첫 번째 전송이 멱등 행을 삽입한 직후(메시지 삽입 직전)에 멈춰, 두 번째 전송이 같은 키 삽입에서 막히게 한다
    const holdingPool = interceptPoolQueries(pool(), async (sql) => {
      if (/insert into "messages"/i.test(sql) && !paused) {
        paused = true;
        await gate;
      }
    });
    const holding = createChatRepository(drizzle({ client: holdingPool, schema }));
    const firstData = sendData(first, { key: 'example-key-shared', content: '첫 대화' });
    const secondData = sendData(second, { key: 'example-key-shared', content: '두 번째 대화' });

    const firstResult = holding.sendMessage(asOwner(first), firstData, NEVER_LIVE);
    await waitForPause(() => paused);
    const secondResult = withWideChat(2, (repository) => repository.sendMessage(asOwner(second), secondData, NEVER_LIVE));
    await waitForLockWaiter(pool(), 1, '%idempotency_keys%');
    releaseGate();

    expect((await firstResult).kind).toBe('created');
    expect(await secondResult).toEqual({ kind: 'key_reused' });
    expect(await countRows(pool(), 'idempotency_keys')).toBe(1);
    expect(await countRows(pool(), 'messages', `session_id = '${second.sessionId}'`)).toBe(0);
    expect(await countRows(pool(), 'messages', `session_id = '${first.sessionId}'`)).toBe(2);
  });

  it('같은 키를 서로 다른 대화에 20개씩 번갈아 동시에 보내도 정확히 하나만 created이고 5xx가 없다', async () => {
    const first = await insertSessionFixture(pool());
    const characterId = await insertCharacter(pool(), first.userId, 'second');
    const versionId = await insertVersion(pool(), characterId);
    const second: SessionFixture = { userId: first.userId, characterId, versionId, sessionId: await insertSession(pool(), first.userId, characterId, versionId) };

    const settled = await withWideChat(40, (repository) =>
      Promise.allSettled(
        Array.from({ length: 20 }, (_unused, index) => {
          const fixture = index % 2 === 0 ? first : second;
          return repository.sendMessage(asOwner(fixture), sendData(fixture, { key: 'example-key-shared', content: `대화 ${fixture.sessionId}` }), NEVER_LIVE);
        }),
      ),
    );

    const rejected = settled.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []));
    expect(rejected).toEqual([]);
    const kinds = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value.kind] : []));
    expect(kinds.filter((kind) => kind === 'created')).toHaveLength(1);
    // 이긴 대화의 같은 요청은 replayed, 진 대화의 요청은 key_reused
    for (const kind of kinds) {
      expect(['created', 'replayed', 'key_reused']).toContain(kind);
    }
    expect(await countRows(pool(), 'idempotency_keys')).toBe(1);
  });
});

async function waitForPause(isPaused: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!isPaused()) {
    if (Date.now() > deadline) {
      throw new Error('first send never reached the pause point');
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

describe('completeGeneration / failGeneration (AC12, AC13)', () => {
  async function streamingFixture(): Promise<{ readonly fixture: SessionFixture; readonly assistant: MessageId }> {
    const fixture = await insertSessionFixture(pool());
    const ids = await createdIds(fixture);
    return { fixture, assistant: ids.assistant };
  }

  it('completeGeneration: streaming 행을 complete로 바꾸고 내용·토큰 수·종료 사유를 저장한다', async () => {
    const { fixture, assistant } = await streamingFixture();

    const updated = await chat.completeGeneration({ sessionId: asSession(fixture), assistantMessageId: assistant, content: '완성된 응답', promptTokens: 40, completionTokens: 7, finishReason: 'length' });

    expect(updated).toBe(true);
    expect(await messageRow(assistant)).toMatchObject({
      status: 'complete',
      content: '완성된 응답',
      prompt_tokens: 40,
      completion_tokens: 7,
      finish_reason: 'length',
      error_code: null,
    });
  });

  it('promptTokens가 null이면 NULL로 저장한다 (제공자가 보내지 않음)', async () => {
    const { fixture, assistant } = await streamingFixture();

    await chat.completeGeneration({ sessionId: asSession(fixture), assistantMessageId: assistant, content: '응답', promptTokens: null, completionTokens: 0, finishReason: 'stop' });

    expect(await messageRow(assistant)).toMatchObject({ status: 'complete', prompt_tokens: null, completion_tokens: 0, finish_reason: 'stop' });
  });

  it('completeGeneration: 이미 complete/failed인 행은 바꾸지 않고 false다 (정리된 행을 되살리지 않는다)', async () => {
    const { fixture, assistant } = await streamingFixture();
    await pool().query("UPDATE messages SET status = 'failed', error_code = 'interrupted' WHERE id = $1", [assistant]);

    const resurrected = await chat.completeGeneration({ sessionId: asSession(fixture), assistantMessageId: assistant, content: '늦은 응답', promptTokens: 1, completionTokens: 1, finishReason: 'stop' });

    expect(resurrected).toBe(false);
    expect(await messageRow(assistant)).toMatchObject({ status: 'failed', content: '', error_code: 'interrupted', finish_reason: null });
  });

  it('completeGeneration: 다른 대화의 ID 조합이면 아무것도 바꾸지 않는다 (session_id 일치 확인)', async () => {
    const { assistant } = await streamingFixture();
    const other = await insertSessionFixture(pool());

    const updated = await chat.completeGeneration({ sessionId: asSession(other), assistantMessageId: assistant, content: 'x', promptTokens: 1, completionTokens: 1, finishReason: 'stop' });

    expect(updated).toBe(false);
    expect((await messageRow(assistant)).status).toBe('streaming');
  });

  it('failGeneration: streaming 행을 failed로 바꾸고 부분 응답과 error_code를 저장한다 (코드 5종 모두)', async () => {
    for (const code of ['ollama_unavailable', 'model_not_installed', 'timeout', 'interrupted', 'internal'] as const) {
      const { fixture, assistant } = await streamingFixture();

      const updated = await chat.failGeneration({ sessionId: asSession(fixture), assistantMessageId: assistant, content: `부분 ${code}`, errorCode: code });

      expect(updated, code).toBe(true);
      expect(await messageRow(assistant), code).toMatchObject({ status: 'failed', content: `부분 ${code}`, error_code: code, finish_reason: null });
    }
  });

  it('failGeneration: 이미 complete인 행은 바꾸지 않고 false다', async () => {
    const { fixture, assistant } = await streamingFixture();
    await chat.completeGeneration({ sessionId: asSession(fixture), assistantMessageId: assistant, content: '완성', promptTokens: 1, completionTokens: 1, finishReason: 'stop' });

    const updated = await chat.failGeneration({ sessionId: asSession(fixture), assistantMessageId: assistant, content: '부분', errorCode: 'internal' });

    expect(updated).toBe(false);
    expect(await messageRow(assistant)).toMatchObject({ status: 'complete', content: '완성', error_code: null });
  });

  it('failGeneration을 두 번 호출하면 두 번째는 false이고 첫 결과가 유지된다', async () => {
    const { fixture, assistant } = await streamingFixture();
    await chat.failGeneration({ sessionId: asSession(fixture), assistantMessageId: assistant, content: '첫 부분', errorCode: 'timeout' });

    const second = await chat.failGeneration({ sessionId: asSession(fixture), assistantMessageId: assistant, content: '둘째', errorCode: 'internal' });

    expect(second).toBe(false);
    expect(await messageRow(assistant)).toMatchObject({ content: '첫 부분', error_code: 'timeout' });
  });
});

describe('failOrphanedGenerations (AC16)', () => {
  it('모든 streaming 행을 failed(interrupted)로 바꾸고 행 수를 돌려준다. 내용과 다른 상태의 행은 그대로다', async () => {
    const first = await insertSessionFixture(pool());
    const second = await insertSessionFixture(pool());
    const a = await createdIds(first);
    const b = await createdIds(second);
    await pool().query("UPDATE messages SET content = '부분' WHERE id = $1", [a.assistant]);
    const done = await insertMessage(pool(), first.sessionId, { parentId: a.assistant, role: 'assistant', status: 'complete', content: '완료' });
    const failed = await insertMessage(pool(), first.sessionId, { parentId: done, role: 'assistant', status: 'failed', content: '실패' });

    const count = await chat.failOrphanedGenerations();

    expect(count).toBe(2);
    expect(await messageRow(a.assistant)).toMatchObject({ status: 'failed', error_code: 'interrupted', content: '부분' });
    expect(await messageRow(b.assistant)).toMatchObject({ status: 'failed', error_code: 'interrupted', content: '' });
    expect(await messageRow(done)).toMatchObject({ status: 'complete', content: '완료', error_code: null });
    expect(await messageRow(failed)).toMatchObject({ status: 'failed', content: '실패', error_code: null });
    // user 메시지도 그대로
    expect((await messageRow(a.user)).status).toBe('complete');
  });

  it('남은 streaming 행이 없으면 0이고 두 번 실행해도 안전하다', async () => {
    const fixture = await insertSessionFixture(pool());
    await createdIds(fixture);

    expect(await chat.failOrphanedGenerations()).toBe(1);
    expect(await chat.failOrphanedGenerations()).toBe(0);
  });

  it('부분 인덱스 messages_streaming_idx를 쓸 수 있다 (순차 스캔을 막으면 인덱스 스캔으로 계획된다)', async () => {
    const connection = await pool().connect();
    try {
      await connection.query('BEGIN');
      await connection.query('SET LOCAL enable_seqscan = off');
      const plan = await connection.query<{ 'QUERY PLAN': string }>(
        "EXPLAIN UPDATE messages SET status = 'failed', error_code = 'interrupted' WHERE status = 'streaming'",
      );
      expect(plan.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain('messages_streaming_idx');
    } finally {
      await connection.query('ROLLBACK');
      connection.release();
    }
  });
});

describe('잠금 순서와 경합 (DB 설계: 대화 행 → 메시지 행 → 키 → 새 행)', () => {
  it('오래된 리프 정리가 메시지 행에서 기다리는 동안에도 전송 트랜잭션은 대화 행 잠금을 쥐고 있다 (순서: 대화 행 먼저)', async () => {
    const fixture = await insertSessionFixture(pool());
    const stale = await createdIds(fixture, { key: 'example-key-0001' });
    const holder = await pool().connect();
    // 다른 트랜잭션이 오래된 streaming 메시지 행을 잠근다 (러너의 완료 쓰기와 같은 행)
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM messages WHERE id = $1 FOR UPDATE', [stale.assistant]);
    const outcome = withWideChat(2, (repository) =>
      repository.sendMessage(asOwner(fixture), sendData(fixture, { key: 'example-key-0002', expectedLeafId: stale.assistant }), NEVER_LIVE),
    );
    try {
      await waitForLockWaiter(pool(), 1, '%update "messages"%');

      // 전송 트랜잭션이 이미 대화 행을 잠갔으므로 NOWAIT로 같은 행을 잠그려는 시도는 즉시 55P03으로 실패한다
      const probe = await pool().connect();
      try {
        await probe.query('BEGIN');
        const failure = await probe
          .query('SELECT id FROM chat_sessions WHERE id = $1 FOR NO KEY UPDATE NOWAIT', [fixture.sessionId])
          .then(() => undefined)
          .catch((error: unknown) => (error instanceof Error && 'code' in error ? error.code : 'unknown'));
        expect(failure).toBe('55P03');
      } finally {
        await probe.query('ROLLBACK');
        probe.release();
      }
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    // 잠금이 풀리면 전송은 정리 후 정상 생성된다
    expect((await outcome).kind).toBe('created');
  });

  it('러너의 완료 쓰기와 새 전송(정리 경로)이 겹쳐도 데드락(40P01)이 없다 (30회 반복)', async () => {
    const settled: PromiseSettledResult<unknown>[] = [];
    for (let round = 0; round < 30; round += 1) {
      const fixture = await insertSessionFixture(pool());
      const stale = await createdIds(fixture, { key: 'example-key-0001' });
      const results = await withWideChat(6, (repository) =>
        Promise.allSettled([
          repository.completeGeneration({ sessionId: asSession(fixture), assistantMessageId: stale.assistant, content: '응답', promptTokens: 1, completionTokens: 1, finishReason: 'stop' }),
          repository.sendMessage(asOwner(fixture), sendData(fixture, { key: 'example-key-0002', expectedLeafId: stale.assistant }), NEVER_LIVE),
          repository.failGeneration({ sessionId: asSession(fixture), assistantMessageId: stale.assistant, content: '부분', errorCode: 'timeout' }),
        ]),
      );
      settled.push(...results);
    }

    const rejected = settled.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []));
    expect(rejected).toEqual([]);
  });

  it('같은 대화에 대한 전송, 대화 수정, 대화 삭제가 겹쳐도 500·데드락이 없다 (혼합 20회)', async () => {
    const fixture = await insertSessionFixture(pool());
    const wideSettled = await withWideChat(30, async (repository, widePool) => {
      const sessions = createSessionRepository(drizzle({ client: widePool, schema }));
      const operations: Promise<unknown>[] = [];
      for (let index = 0; index < 20; index += 1) {
        operations.push(repository.sendMessage(asOwner(fixture), sendData(fixture, { key: `example-key-${String(index).padStart(4, '0')}`, content: `메시지 ${String(index)}` }), (id) => id.length > 0));
        if (index % 5 === 0) {
          operations.push(sessions.update(asOwner(fixture), asSession(fixture), { title: `제목 ${String(index)}` }));
        }
      }
      operations.push(sessions.remove(asOwner(fixture), asSession(fixture)));
      return Promise.allSettled(operations);
    });

    const rejected = wideSettled.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []));
    expect(rejected).toEqual([]);
  });
});
