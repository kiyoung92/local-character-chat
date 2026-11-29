import { describe, expectTypeOf, it } from 'vitest';

import type {
  BlobSha256,
  CharacterId,
  ChunkId,
  EventId,
  MessageId,
  ModelProfileId,
  SessionId,
  UserId,
} from '../src/index.js';
import { CharacterIdSchema, LOCAL_USER_ID, UserIdSchema, newMessageId } from '../src/index.js';

function takesUserId(id: UserId): UserId {
  return id;
}

function takesSessionId(id: SessionId): SessionId {
  return id;
}

describe('브랜드 ID 타입', () => {
  it('서로 다른 엔티티의 ID는 서로 대입할 수 없다', () => {
    expectTypeOf<UserId>().not.toEqualTypeOf<CharacterId>();
    expectTypeOf<UserId>().not.toExtend<CharacterId>();
    expectTypeOf<CharacterId>().not.toExtend<UserId>();
    expectTypeOf<SessionId>().not.toExtend<MessageId>();
    expectTypeOf<MessageId>().not.toExtend<SessionId>();
    expectTypeOf<ChunkId>().not.toExtend<BlobSha256>();
    expectTypeOf<EventId>().not.toExtend<MessageId>();
  });

  it('일반 string은 브랜드 ID에 대입할 수 없지만 브랜드 ID는 string으로 쓸 수 있다', () => {
    expectTypeOf<string>().not.toExtend<UserId>();
    expectTypeOf<string>().not.toExtend<ModelProfileId>();
    expectTypeOf<UserId>().toExtend<string>();
    expectTypeOf<ModelProfileId>().toExtend<string>();
  });

  it('스키마 파싱 결과와 헬퍼의 반환 타입이 브랜드 타입이다', () => {
    expectTypeOf(UserIdSchema.parse('x')).toEqualTypeOf<UserId>();
    expectTypeOf(CharacterIdSchema.parse('x')).toEqualTypeOf<CharacterId>();
    expectTypeOf(LOCAL_USER_ID).toEqualTypeOf<UserId>();
    expectTypeOf(newMessageId()).toEqualTypeOf<MessageId>();
  });

  it('잘못된 ID를 함수 인자로 넘기면 컴파일 에러가 난다', () => {
    const character = CharacterIdSchema.parse('00000000-0000-4000-8000-000000000002');

    takesUserId(LOCAL_USER_ID);
    // @ts-expect-error CharacterId는 UserId 매개변수에 대입할 수 없다
    takesUserId(character);
    // @ts-expect-error 브랜드가 없는 문자열은 SessionId 매개변수에 대입할 수 없다
    takesSessionId('00000000-0000-4000-8000-000000000003');
  });
});
