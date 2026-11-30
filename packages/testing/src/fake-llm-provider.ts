import type {
  InstalledModel,
  LlmChatChunk,
  LlmChatRequest,
  LlmError,
  LlmFinishReason,
  LlmProvider,
  LlmUsage,
} from '@lcc/core';
import { err, ok } from '@lcc/shared';
import type { Result } from '@lcc/shared';

// 스크립트로 정해 둔 토큰을 그대로 흘려보내는 LlmProvider 테스트 대역

export interface FakeLlmScript {
  // 순서대로 내보낼 토큰 텍스트
  readonly tokens: readonly string[];
  readonly finishReason?: LlmFinishReason;
  readonly usage?: LlmUsage;
  // 토큰 사이 지연 (ms). 지연 중에도 abort에 즉시 반응한다.
  readonly tokenDelayMs?: number;
  // 지정하면 afterTokens개의 토큰을 내보낸 뒤 이 오류로 reject된다.
  readonly failure?: { readonly error: Error; readonly afterTokens: number };
  // 지정하면 첫 토큰(또는 done)을 내보내기 전에 이 Promise가 resolve될 때까지 멈춘다.
  // 멈춘 동안에도 abort에 즉시 반응한다 (생성 중 상태를 결정적으로 유지하는 테스트용).
  readonly gate?: Promise<void>;
  // 지정하면 afterTokens개의 토큰을 내보낸 뒤 release가 resolve될 때까지 멈춘다 (abort에는 즉시 반응).
  readonly holdAfterTokens?: { readonly afterTokens: number; readonly release: Promise<void> };
}

export interface FakeLlmProviderOptions {
  // enqueueScript로 넣은 스크립트가 없을 때 쓰는 기본 스크립트
  readonly defaultScript?: FakeLlmScript;
  readonly installedModels?: readonly InstalledModel[];
  // 지정하면 listInstalledModels가 이 오류를 Result로 돌려준다.
  readonly listModelsError?: LlmError;
}

export interface RecordedChatCall {
  readonly request: LlmChatRequest;
  readonly signal: AbortSignal;
}

const DEFAULT_SCRIPT: FakeLlmScript = { tokens: ['안녕', '하세요'] };

function buildDefaultUsage(tokenCount: number): LlmUsage {
  return {
    promptTokens: 0,
    promptCachedTokens: null,
    completionTokens: tokenCount,
    promptEvalMs: null,
    evalMs: null,
    totalMs: null,
  };
}

// signal.reason이 Error가 아닐 수도 있으므로 항상 Error로 정규화해 던진다
function toAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  return new DOMException('The operation was aborted.', 'AbortError');
}

function sleepUnlessAborted(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(toAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

// promise가 resolve될 때까지 기다리되 abort되면 즉시 reject한다
function waitUnlessAborted(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(toAbortError(signal));
      return;
    }
    const onAbort = (): void => {
      reject(toAbortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error('gate rejected'));
      },
    );
  });
}

export class FakeLlmProvider implements LlmProvider {
  // 호출 기록 (chat 호출 순서대로)
  readonly chatCalls: RecordedChatCall[] = [];
  listInstalledModelsCallCount = 0;

  private readonly queuedScripts: FakeLlmScript[] = [];
  private readonly defaultScript: FakeLlmScript;
  private readonly installedModels: readonly InstalledModel[];
  private readonly listModelsError: LlmError | undefined;

  constructor(options: FakeLlmProviderOptions = {}) {
    this.defaultScript = options.defaultScript ?? DEFAULT_SCRIPT;
    this.installedModels = options.installedModels ?? [];
    this.listModelsError = options.listModelsError;
  }

  // 다음 chat 호출 한 번에 쓸 스크립트를 큐에 넣는다 (FIFO)
  enqueueScript(script: FakeLlmScript): this {
    this.queuedScripts.push(script);
    return this;
  }

  chat(request: LlmChatRequest, signal: AbortSignal): AsyncIterable<LlmChatChunk> {
    this.chatCalls.push({ request, signal });
    const script = this.queuedScripts.shift() ?? this.defaultScript;
    return this.stream(script, signal);
  }

  listInstalledModels(signal: AbortSignal): Promise<Result<readonly InstalledModel[], LlmError>> {
    this.listInstalledModelsCallCount += 1;
    if (signal.aborted) {
      return Promise.resolve(err({ kind: 'aborted', message: 'listInstalledModels aborted' }));
    }
    if (this.listModelsError !== undefined) {
      return Promise.resolve(err(this.listModelsError));
    }
    return Promise.resolve(ok(this.installedModels));
  }

  private async *stream(script: FakeLlmScript, signal: AbortSignal): AsyncGenerator<LlmChatChunk, void, undefined> {
    const delayMs = script.tokenDelayMs ?? 0;
    let emitted = 0;
    if (script.gate !== undefined) {
      await waitUnlessAborted(script.gate, signal);
    }
    for (const text of script.tokens) {
      if (emitted === script.holdAfterTokens?.afterTokens) {
        await waitUnlessAborted(script.holdAfterTokens.release, signal);
      }
      if (signal.aborted) {
        throw toAbortError(signal);
      }
      if (emitted === script.failure?.afterTokens) {
        throw script.failure.error;
      }
      if (delayMs > 0) {
        await sleepUnlessAborted(delayMs, signal);
      }
      yield { type: 'token', text };
      emitted += 1;
    }
    if (emitted === script.holdAfterTokens?.afterTokens) {
      await waitUnlessAborted(script.holdAfterTokens.release, signal);
    }
    if (signal.aborted) {
      throw toAbortError(signal);
    }
    if (emitted === script.failure?.afterTokens) {
      throw script.failure.error;
    }
    yield {
      type: 'done',
      finishReason: script.finishReason ?? 'stop',
      usage: script.usage ?? buildDefaultUsage(emitted),
    };
  }
}
