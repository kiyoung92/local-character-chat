import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import {
  CreateSessionRequestSchema,
  SessionIdSchema,
  SessionListQuerySchema,
  SessionListResponseSchema,
  SessionMessageListResponseSchema,
  SessionMessagesQuerySchema,
  SessionSchema,
  UpdateSessionRequestSchema,
} from '@lcc/shared';
import type {
  CreateSessionInput,
  Session,
  SessionId,
  SessionListQueryInput,
  SessionListResponse,
  SessionMessageListResponse,
  SessionMessagesQueryInput,
  UpdateSessionInput,
} from '@lcc/shared';

import { ZodResponse } from '../common/zod-response.decorator.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { SessionsService } from './sessions.service.js';

// /api/sessions. 변경 요청은 mutation guard(Origin/Sec-Fetch-Site, JSON Content-Type)를 먼저 통과해야 한다.
// GET/PATCH/DELETE :id와 GET :id/messages는 세그먼트 수가 달라 겹치지 않고, :id는 UUID만 받는다.
@Controller('sessions')
export class SessionsController {
  constructor(@Inject(SessionsService) private readonly sessions: SessionsService) {}

  // ?characterId=&limit= (알 수 없는 쿼리 키는 400)
  @Get()
  @ZodResponse(SessionListResponseSchema)
  async list(@Query(new ZodValidationPipe(SessionListQuerySchema)) query: SessionListQueryInput): Promise<SessionListResponse> {
    return this.sessions.list(query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ZodResponse(SessionSchema)
  async create(@Body(new ZodValidationPipe(CreateSessionRequestSchema)) body: CreateSessionInput): Promise<Session> {
    return this.sessions.create(body);
  }

  @Get(':id')
  @ZodResponse(SessionSchema)
  async get(@Param('id', new ZodValidationPipe(SessionIdSchema)) id: SessionId): Promise<Session> {
    return this.sessions.get(id);
  }

  @Patch(':id')
  @ZodResponse(SessionSchema)
  async update(
    @Param('id', new ZodValidationPipe(SessionIdSchema)) id: SessionId,
    @Body(new ZodValidationPipe(UpdateSessionRequestSchema)) body: UpdateSessionInput,
  ): Promise<Session> {
    return this.sessions.update(id, body);
  }

  // 본문 없는 204 (Content-Type 없이 호출한다)
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', new ZodValidationPipe(SessionIdSchema)) id: SessionId): Promise<void> {
    await this.sessions.remove(id);
  }

  // 활성 경로의 최신 페이지 (페이지 안에서는 루트 쪽부터 시간 순). ?before=&limit= (기본 50, 최대 200).
  // 알 수 없는 쿼리 키는 400. 쿼리와 :id가 둘 다 틀렸을 때 어느 쪽이 보고되는지는 계약이 아니다
  @Get(':id/messages')
  @ZodResponse(SessionMessageListResponseSchema)
  async listMessages(
    @Query(new ZodValidationPipe(SessionMessagesQuerySchema)) query: SessionMessagesQueryInput,
    @Param('id', new ZodValidationPipe(SessionIdSchema)) id: SessionId,
  ): Promise<SessionMessageListResponse> {
    return this.sessions.listMessages(id, query);
  }
}
