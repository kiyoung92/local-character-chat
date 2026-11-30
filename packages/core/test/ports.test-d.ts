import type { EventEnvelope, Result, UserId } from '@lcc/shared';
import { describe, expectTypeOf, it } from 'vitest';

import type {
  BlobStorage,
  CharacterSearch,
  CurrentUser,
  EmbeddingProvider,
  EventBus,
  EventConsumer,
  GenerationBuffer,
  ImageGenerator,
  BufferedDoneEvent,
  LlmChatChunk,
  LlmChatFailure,
  LlmDoneChunk,
  LlmError,
  LlmFinishReason,
  LlmUsage,
  LlmProvider,
  MessageRepository,
  OutboxRelay,
  PortError,
  PortErrorKind,
  Reranker,
  SafetyClassifier,
  SafetyFilter,
  SettingsStore,
  TokenCounter,
  Tokenizer,
  Tracer,
  VectorStore,
} from '../src/index.js';

// 설계 문서 §4의 포트 18종이 모두 export 되는지 컴파일 타임에 확인한다.
// 하나라도 빠지면 위의 import가 타입 에러가 되어 `make typecheck`와 타입 테스트가 실패한다.
type AllPorts = [
  LlmProvider,
  EmbeddingProvider,
  VectorStore,
  MessageRepository,
  CharacterSearch,
  EventBus,
  EventConsumer,
  OutboxRelay,
  Reranker,
  SafetyFilter,
  SafetyClassifier,
  GenerationBuffer,
  SettingsStore,
  Tracer,
  CurrentUser,
  BlobStorage,
  ImageGenerator,
  Tokenizer,
];

describe('@lcc/core 포트 타입', () => {
  it('포트는 설계 문서의 18종이다', () => {
    expectTypeOf<AllPorts['length']>().toEqualTypeOf<18>();
  });

  it('LlmProvider.chat은 AbortSignal을 받고 청크 스트림을 돌려준다', () => {
    expectTypeOf<LlmProvider['chat']>().parameter(1).toEqualTypeOf<AbortSignal>();
    expectTypeOf<LlmProvider['chat']>().returns.toEqualTypeOf<AsyncIterable<LlmChatChunk>>();
  });

  it('LlmUsage: promptTokens는 null 허용, promptCachedTokens가 추가되었다 (I6)', () => {
    expectTypeOf<LlmUsage['promptTokens']>().toEqualTypeOf<number | null>();
    expectTypeOf<LlmUsage['promptCachedTokens']>().toEqualTypeOf<number | null>();
    expectTypeOf<LlmUsage['completionTokens']>().toEqualTypeOf<number>();
    expectTypeOf<LlmDoneChunk['usage']>().toEqualTypeOf<LlmUsage>();
  });

  it('LlmChatFailure는 kind로 판별되는 5종 유니온이다 (I6)', () => {
    expectTypeOf<LlmChatFailure['kind']>().toEqualTypeOf<
      'connection' | 'model_not_installed' | 'http_status' | 'invalid_response' | 'stream_error'
    >();
    expectTypeOf<Extract<LlmChatFailure, { kind: 'model_not_installed' }>>().toHaveProperty('model');
    expectTypeOf<Extract<LlmChatFailure, { kind: 'http_status' }>>().toHaveProperty('status');
  });

  it('BufferedDoneEvent는 finishReason을 가진다 (I6)', () => {
    expectTypeOf<BufferedDoneEvent['finishReason']>().toEqualTypeOf<LlmFinishReason>();
  });

  it('예상된 실패는 Result<T, PortError 계열>로 표현한다', () => {
    expectTypeOf<ReturnType<LlmProvider['listInstalledModels']>>().toExtend<Promise<Result<unknown, LlmError>>>();
    expectTypeOf<LlmProvider['listInstalledModels']>().parameter(0).toEqualTypeOf<AbortSignal>();
  });

  it('EventBus.publish는 봉투와 AbortSignal을 받는다', () => {
    expectTypeOf<EventBus['publish']>().parameter(2).toEqualTypeOf<EventEnvelope>();
    expectTypeOf<EventBus['publish']>().parameter(3).toEqualTypeOf<AbortSignal>();
  });

  it('CurrentUser.get은 브랜드 UserId를 돌려준다', () => {
    expectTypeOf<CurrentUser['get']>().returns.toEqualTypeOf<UserId>();
  });

  it('PortError는 kind로 판별되는 유니온이다', () => {
    expectTypeOf<PortErrorKind>().toEqualTypeOf<
      'timeout' | 'aborted' | 'unavailable' | 'invalid_response' | 'not_found' | 'conflict' | 'unknown'
    >();
    expectTypeOf<PortError>().toHaveProperty('message');
  });

  it('EmbeddingProvider.dimensions와 Tokenizer.modelId는 읽기 전용 속성이다', () => {
    expectTypeOf<EmbeddingProvider['dimensions']>().toBeNumber();
    expectTypeOf<Tokenizer['modelId']>().toBeString();
    expectTypeOf<Tokenizer['count']>().returns.toBeNumber();
  });

  it('TokenCounter는 modelId와 count만 가진 최소 포트이고 Tokenizer가 이를 확장한다 (캐릭터 토큰 추정용)', () => {
    expectTypeOf<TokenCounter['modelId']>().toBeString();
    expectTypeOf<TokenCounter['count']>().parameters.toEqualTypeOf<[text: string]>();
    expectTypeOf<TokenCounter['count']>().returns.toBeNumber();
    expectTypeOf<keyof TokenCounter>().toEqualTypeOf<'modelId' | 'count'>();
    expectTypeOf<Tokenizer>().toExtend<TokenCounter>();
    expectTypeOf<TokenCounter>().not.toExtend<Tokenizer>();
    expectTypeOf<Tokenizer>().toHaveProperty('countMessages');
  });
});
