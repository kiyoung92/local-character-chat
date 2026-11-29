import type { TokenEstimator } from '@lcc/adapters';
import type { ChatContextVersionRecord, SessionMessageRecord } from '@lcc/db';
import { describe, expectTypeOf, it } from 'vitest';

import type {
  ContextCharacterVersion,
  ContextHistoryMessage,
  ContextTokenEstimator,
} from '../src/chat-context/context-builder.js';

// 컨텍스트 빌더의 입력 타입이 저장소/어댑터 타입과 구조적으로 호환되는지 컴파일 타임에 확인한다 (CR-3).
// 이 파일은 런타임에는 아무것도 하지 않고, `make typecheck`(apps/api의 tsc)가 test/**/*.ts를 검사할 때 의미가 있다.
// 어느 한쪽 필드를 바꾸면(이름, 타입, 옵션 여부) 서비스 연결부가 아니라 여기서 먼저 컴파일 오류가 난다.

describe('채팅 컨텍스트 빌더 입력 타입 호환성 (컴파일 타임)', () => {
  it('@lcc/db ChatContextVersionRecord는 ContextCharacterVersion에 대입된다', () => {
    expectTypeOf<ChatContextVersionRecord>().toExtend<ContextCharacterVersion>();
  });

  it('@lcc/db SessionMessageRecord는 ContextHistoryMessage에 대입된다', () => {
    expectTypeOf<SessionMessageRecord>().toExtend<ContextHistoryMessage>();
    expectTypeOf<readonly SessionMessageRecord[]>().toExtend<readonly ContextHistoryMessage[]>();
  });

  it('@lcc/adapters TokenEstimator는 ContextTokenEstimator에 대입된다', () => {
    expectTypeOf<TokenEstimator>().toExtend<ContextTokenEstimator>();
  });

  it('대조군: 호환되지 않는 모양은 대입되지 않는다 (검사가 실제로 동작한다)', () => {
    // 필수 필드 누락
    expectTypeOf<Omit<ChatContextVersionRecord, 'lang'>>().not.toExtend<ContextCharacterVersion>();
    // 필드 타입 불일치 (lang이 CharacterLang이 아니라 string)
    expectTypeOf<Omit<ChatContextVersionRecord, 'lang'> & { readonly lang: string }>().not.toExtend<ContextCharacterVersion>();
    expectTypeOf<Omit<SessionMessageRecord, 'status'>>().not.toExtend<ContextHistoryMessage>();
    expectTypeOf<Omit<TokenEstimator, 'count'>>().not.toExtend<ContextTokenEstimator>();
  });
});
