import { v4 as uuidv4, v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';

import {
  AssetIdSchema,
  BlobSha256Schema,
  CharacterIdSchema,
  ChunkIdSchema,
  DeadLetterIdSchema,
  EventIdSchema,
  FactIdSchema,
  GenerationIdSchema,
  ImageGenerationIdSchema,
  ImportIdSchema,
  LOCAL_USER_ID,
  LlmCallIdSchema,
  LorebookEntryIdSchema,
  MODEL_PROFILE_ID_PATTERN,
  MessageIdSchema,
  ModelProfileIdSchema,
  NoteIdSchema,
  PersonaIdSchema,
  SessionIdSchema,
  SummaryIdSchema,
  TagIdSchema,
  UserIdSchema,
  CharacterVersionIdSchema,
  newMessageId,
} from '../src/index.js';

const UUID_ID_SCHEMAS = {
  UserId: UserIdSchema,
  PersonaId: PersonaIdSchema,
  CharacterId: CharacterIdSchema,
  CharacterVersionId: CharacterVersionIdSchema,
  TagId: TagIdSchema,
  LorebookEntryId: LorebookEntryIdSchema,
  SessionId: SessionIdSchema,
  MessageId: MessageIdSchema,
  GenerationId: GenerationIdSchema,
  SummaryId: SummaryIdSchema,
  FactId: FactIdSchema,
  NoteId: NoteIdSchema,
  DeadLetterId: DeadLetterIdSchema,
  LlmCallId: LlmCallIdSchema,
  AssetId: AssetIdSchema,
  ImageGenerationId: ImageGenerationIdSchema,
  ImportId: ImportIdSchema,
} as const;

describe('UUID 기반 ID 스키마', () => {
  for (const [name, schema] of Object.entries(UUID_ID_SCHEMAS)) {
    it(`${name}: 올바른 UUID를 받아들이고 값을 그대로 돌려준다`, () => {
      const id = uuidv4();
      expect(schema.parse(id)).toBe(id);
    });

    it(`${name}: UUID가 아닌 값과 비문자열을 거부한다`, () => {
      expect(schema.safeParse('not-a-uuid').success).toBe(false);
      expect(schema.safeParse('').success).toBe(false);
      expect(schema.safeParse(123).success).toBe(false);
      expect(schema.safeParse(null).success).toBe(false);
      expect(schema.safeParse(undefined).success).toBe(false);
    });
  }
});

describe('LOCAL_USER_ID', () => {
  it('고정된 값을 가지며 UserIdSchema를 통과한다', () => {
    expect(LOCAL_USER_ID).toBe('00000000-0000-4000-8000-000000000001');
    expect(UserIdSchema.safeParse(LOCAL_USER_ID).success).toBe(true);
  });
});

describe('EventIdSchema', () => {
  it('UUIDv7만 허용한다', () => {
    const v7 = uuidv7();
    expect(EventIdSchema.parse(v7)).toBe(v7);
    expect(EventIdSchema.safeParse(uuidv4()).success).toBe(false);
  });
});

describe('newMessageId', () => {
  it('UUIDv7 형식의 MessageId를 발급한다', () => {
    const id = newMessageId();
    expect(MessageIdSchema.safeParse(id).success).toBe(true);
    // 버전 니블(13번째 문자)이 7이다
    expect(id.charAt(14)).toBe('7');
  });

  it('발급 순서대로 사전순 정렬되고 중복이 없다 (시간 순 정렬 가능)', () => {
    const ids = Array.from({ length: 200 }, () => newMessageId());
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });
});

describe('ChunkIdSchema / BlobSha256Schema', () => {
  const validHash = 'a'.repeat(64);

  for (const [name, schema] of [
    ['ChunkId', ChunkIdSchema],
    ['BlobSha256', BlobSha256Schema],
  ] as const) {
    it(`${name}: 소문자 64자리 hex만 허용한다`, () => {
      expect(schema.parse(validHash)).toBe(validHash);
      expect(schema.safeParse('0123456789abcdef'.repeat(4)).success).toBe(true);
      expect(schema.safeParse('A'.repeat(64)).success).toBe(false);
      expect(schema.safeParse('a'.repeat(63)).success).toBe(false);
      expect(schema.safeParse('a'.repeat(65)).success).toBe(false);
      expect(schema.safeParse('g'.repeat(64)).success).toBe(false);
      expect(schema.safeParse('').success).toBe(false);
    });
  }
});

describe('ModelProfileIdSchema', () => {
  it('models.yaml에서 쓰는 슬러그를 허용한다', () => {
    for (const id of ['qwen3-8b', 'exaone-3.5-7.8b', 'bge-m3', 'flux2-klein-4b', 'a']) {
      expect(ModelProfileIdSchema.parse(id)).toBe(id);
    }
  });

  it('대문자, 공백, 연속 구분자, 앞뒤 구분자, 빈 값, 65자 이상을 거부한다', () => {
    for (const id of ['Qwen3', 'qwen 3', 'a--b', 'a..b', '-a', 'a-', '.a', '', 'a'.repeat(65), 'a_b']) {
      expect(ModelProfileIdSchema.safeParse(id).success, id).toBe(false);
    }
  });

  it('64자까지는 허용한다', () => {
    expect(ModelProfileIdSchema.safeParse('a'.repeat(64)).success).toBe(true);
  });

  it('MODEL_PROFILE_ID_PATTERN을 공개한다', () => {
    expect(MODEL_PROFILE_ID_PATTERN.test('qwen3-8b')).toBe(true);
  });
});
