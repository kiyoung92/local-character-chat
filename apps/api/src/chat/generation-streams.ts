import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { ServerEnv } from '@lcc/adapters';
import { API_ERROR_CODES, assertNever } from '@lcc/shared';
import type { GenerationId, UserId } from '@lcc/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ServerResponse } from 'node:http';
import type { Logger } from 'pino';

import { ApiHttpException } from '../common/api-http.exception.js';
import { ROOT_LOGGER, SERVER_ENV } from '../config/env.module.js';
import { GenerationRegistry, shuttingDownException } from './generation-registry.js';
import { InMemoryGenerationBuffer } from './in-memory-generation-buffer.js';
import type { GenerationSubscribeError } from './in-memory-generation-buffer.js';
import {
  formatBufferedEvent,
  formatMetaFrame,
  SSE_HEARTBEAT_FRAME,
  SSE_RESPONSE_HEADERS,
  writeWithBackpressure,
} from './sse.js';

// GET /api/generations/:id/stream 응답 처리.
// - 검증과 조회(404/429)는 hijack 전에 끝내 JSON 오류가 ApiExceptionFilter를 거치게 한다
// - hijack 뒤에는 상태 코드를 바꿀 수 없으므로 스트림 안의 이벤트만 보낼 수 있다
// - 클라이언트가 끊으면 구독만 끝난다 (생성은 계속된다). Last-Event-ID는 I6에서 무시한다 (항상 offset 0부터 재생)

export const GENERATION_NOT_FOUND_MESSAGE = 'Generation not found';
export const TOO_MANY_STREAMS_MESSAGE = 'Too many stream connections';

interface OpenStream {
  readonly raw: ServerResponse;
  readonly abort: AbortController;
}

function subscribeError(error: GenerationSubscribeError): ApiHttpException {
  switch (error.kind) {
    case 'not_found':
      return new ApiHttpException(HttpStatus.NOT_FOUND, API_ERROR_CODES.GENERATION_NOT_FOUND, GENERATION_NOT_FOUND_MESSAGE);
    case 'too_many_subscribers':
      return new ApiHttpException(
        HttpStatus.TOO_MANY_REQUESTS,
        API_ERROR_CODES.TOO_MANY_REQUESTS,
        TOO_MANY_STREAMS_MESSAGE,
      );
    default:
      return assertNever(error);
  }
}

@Injectable()
export class GenerationStreams {
  private readonly open = new Set<OpenStream>();
  private readonly logger: Logger;

  constructor(
    @Inject(InMemoryGenerationBuffer) private readonly buffer: InMemoryGenerationBuffer,
    @Inject(SERVER_ENV) private readonly env: ServerEnv,
    @Inject(ROOT_LOGGER) rootLogger: Logger,
    // 종료 중 새 구독 거부용 (종료 여부만 읽는다)
    @Inject(GenerationRegistry) private readonly registry: GenerationRegistry,
  ) {
    this.logger = rootLogger.child({ context: 'GenerationStreams' });
  }

  get openCount(): number {
    return this.open.size;
  }

  async serve(owner: UserId, generationId: GenerationId, request: FastifyRequest, reply: FastifyReply): Promise<void> {
    // 종료 중이면 새 구독을 받지 않는다 (503 JSON, hijack 전). 이 검사부터 open 등록까지 await가 없으므로
    // 종료 처리의 closeAll이 등록된 스트림을 모두 닫는다
    if (this.registry.shuttingDown) {
      throw shuttingDownException();
    }
    if (request.method === 'HEAD') {
      // HEAD는 헤더만 보낸다 (구독 수에 넣지 않는다)
      if (this.buffer.lookup(owner, generationId) === undefined) {
        throw subscribeError({ kind: 'not_found' });
      }
      reply.hijack();
      reply.raw.writeHead(HttpStatus.OK, SSE_RESPONSE_HEADERS);
      reply.raw.end();
      return;
    }

    const subscription = this.buffer.subscribe(owner, generationId);
    if (!subscription.ok) {
      throw subscribeError(subscription.error);
    }

    reply.hijack();
    const raw = reply.raw;
    const stream: OpenStream = { raw, abort: new AbortController() };
    const onClose = (): void => {
      stream.abort.abort();
    };
    raw.once('close', onClose);
    this.open.add(stream);
    const heartbeat = setInterval(() => {
      if (!raw.writableEnded && !raw.destroyed) {
        raw.write(SSE_HEARTBEAT_FRAME);
      }
    }, this.env.sseHeartbeatIntervalMs);

    try {
      raw.writeHead(HttpStatus.OK, SSE_RESPONSE_HEADERS);
      // 첫 토큰 전에도 클라이언트(와 프록시)가 응답 헤더를 바로 받게 한다
      raw.flushHeaders();
      await writeWithBackpressure(raw, formatMetaFrame(subscription.value.meta));
      for await (const event of this.buffer.read(generationId, 0, stream.abort.signal)) {
        await writeWithBackpressure(raw, formatBufferedEvent(event));
      }
    } catch (error: unknown) {
      // 헤더를 보낸 뒤라 JSON 오류로 바꿀 수 없다. 내용 없이 오류 이름만 남긴다
      this.logger.warn(
        { generationId, errName: error instanceof Error ? error.name : typeof error },
        'generation stream failed',
      );
    } finally {
      clearInterval(heartbeat);
      raw.removeListener('close', onClose);
      subscription.value.release();
      this.open.delete(stream);
      if (!raw.writableEnded) {
        raw.end();
      }
    }
  }

  // 종료 처리: 열린 스트림을 모두 끝낸다 (app.close()가 열린 연결 때문에 멈추지 않게)
  closeAll(): void {
    for (const stream of this.open) {
      stream.abort.abort();
      if (!stream.raw.writableEnded) {
        stream.raw.end();
      }
    }
  }
}
