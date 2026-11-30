import { Body, Controller, createParamDecorator, Get, HttpStatus, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { ExecutionContext, PipeTransform } from '@nestjs/common';
import {
  API_ERROR_CODES,
  GenerationIdSchema,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  SendMessageRequestSchema,
  SendMessageResponseSchema,
  SessionIdSchema,
} from '@lcc/shared';
import type { CurrentUser } from '@lcc/core';
import type { GenerationId, IdempotencyKey, SendMessageRequest, SendMessageResponse, SessionId } from '@lcc/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { ApiHttpException } from '../common/api-http.exception.js';
import { ZodResponse } from '../common/zod-response.decorator.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CURRENT_USER } from '../infra/current-user.module.js';
import { ChatService } from './chat.service.js';
import { GenerationStreams } from './generation-streams.js';

// 요청 헤더 값 (파이프를 붙일 수 있도록 커스텀 파라미터 데코레이터로 만든다. @Headers()는 파이프를 받지 않는다)
const RequestHeader = createParamDecorator((name: string, context: ExecutionContext): unknown => {
  const request = context.switchToHttp().getRequest<FastifyRequest>();
  return request.headers[name];
});

// Idempotency-Key 헤더 검증 (400, details path `headers.idempotency-key`). 키 값은 응답/로그에 넣지 않는다.
// 같은 헤더가 여러 번 오면 Node가 ', '로 이어 붙이므로 형식 검사에서 거부된다.
class IdempotencyKeyPipe implements PipeTransform<unknown, IdempotencyKey> {
  transform(value: unknown): IdempotencyKey {
    const parsed = IdempotencyKeySchema.safeParse(value);
    if (!parsed.success) {
      throw new ApiHttpException(HttpStatus.BAD_REQUEST, API_ERROR_CODES.VALIDATION_FAILED, 'Request validation failed', [
        { path: `headers.${IDEMPOTENCY_KEY_HEADER}`, message: parsed.error.issues[0]?.message ?? 'invalid header' },
      ]);
    }
    return parsed.data;
  }
}

// 채팅 전송과 생성 스트림.
// - POST /api/sessions/:id/messages: mutation guard(403/415)를 먼저 통과한다. 헤더/본문/:id 검증은 모두 400이며,
//   여러 개가 동시에 틀렸을 때 어느 것이 보고되는지는 계약이 아니다 (Nest가 파라미터 파이프를 병렬로 실행한다)
// - GET /api/generations/:id/stream: 안전한 메서드라 mutation guard 대상이 아니며 Host 허용 목록(421)은 적용된다. CORS 헤더 없음
@Controller()
export class ChatController {
  constructor(
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(GenerationStreams) private readonly streams: GenerationStreams,
    @Inject(CURRENT_USER) private readonly currentUser: CurrentUser,
  ) {}

  // 202 = 새 생성 시작, 200 = 같은 키·같은 내용의 재전송 (같은 ID)
  @Post('sessions/:id/messages')
  @ZodResponse(SendMessageResponseSchema)
  async send(
    @RequestHeader(IDEMPOTENCY_KEY_HEADER, new IdempotencyKeyPipe()) idempotencyKey: IdempotencyKey,
    @Body(new ZodValidationPipe(SendMessageRequestSchema)) body: SendMessageRequest,
    @Param('id', new ZodValidationPipe(SessionIdSchema)) id: SessionId,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<SendMessageResponse> {
    const result = await this.chat.send(id, idempotencyKey, body.content);
    void reply.code(result.status);
    return result.body;
  }

  // SSE (text/event-stream). 연결마다 meta를 먼저 보내고 offset 0부터 재생한 뒤 실시간으로 이어 간다
  @Get('generations/:id/stream')
  async stream(
    @Param('id', new ZodValidationPipe(GenerationIdSchema)) id: GenerationId,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    await this.streams.serve(this.currentUser.get(), id, request, reply);
  }
}
