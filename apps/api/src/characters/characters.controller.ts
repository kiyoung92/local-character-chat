import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post } from '@nestjs/common';
import {
  CharacterIdSchema,
  CharacterListResponseSchema,
  CharacterSchema,
  CharacterTokenEstimateRequestSchema,
  CharacterTokenEstimateSchema,
  CreateCharacterRequestSchema,
  PublishCharacterVersionRequestSchema,
  UpdateCharacterRequestSchema,
} from '@lcc/shared';
import type {
  Character,
  CharacterId,
  CharacterListResponse,
  CharacterTokenEstimate,
  CharacterTokenEstimateInput,
  CreateCharacterInput,
  PublishCharacterVersionInput,
  UpdateCharacterInput,
} from '@lcc/shared';

import { ZodResponse } from '../common/zod-response.decorator.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CharactersService } from './characters.service.js';

// /api/characters. 변경 요청은 mutation guard(Origin/Sec-Fetch-Site, JSON Content-Type)를 먼저 통과해야 한다.
// 고정 경로(token-estimate)를 :id 경로보다 먼저 선언한다. POST /characters/token-estimate와
// POST /characters/:id/versions는 세그먼트 수가 달라 겹치지 않고, GET/PATCH/DELETE :id는 UUID만 받는다.
@Controller('characters')
export class CharactersController {
  constructor(@Inject(CharactersService) private readonly characters: CharactersService) {}

  // 저장하지 않는 계산이라 200
  @Post('token-estimate')
  @HttpCode(HttpStatus.OK)
  @ZodResponse(CharacterTokenEstimateSchema)
  estimateTokens(
    @Body(new ZodValidationPipe(CharacterTokenEstimateRequestSchema)) body: CharacterTokenEstimateInput,
  ): CharacterTokenEstimate {
    return this.characters.estimateTokens(body);
  }

  @Get()
  @ZodResponse(CharacterListResponseSchema)
  async list(): Promise<CharacterListResponse> {
    return this.characters.list();
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ZodResponse(CharacterSchema)
  async create(@Body(new ZodValidationPipe(CreateCharacterRequestSchema)) body: CreateCharacterInput): Promise<Character> {
    return this.characters.create(body);
  }

  @Get(':id')
  @ZodResponse(CharacterSchema)
  async get(@Param('id', new ZodValidationPipe(CharacterIdSchema)) id: CharacterId): Promise<Character> {
    return this.characters.get(id);
  }

  // 이름만 바꾼다 (버전 변경 없음)
  @Patch(':id')
  @ZodResponse(CharacterSchema)
  async rename(
    @Param('id', new ZodValidationPipe(CharacterIdSchema)) id: CharacterId,
    @Body(new ZodValidationPipe(UpdateCharacterRequestSchema)) body: UpdateCharacterInput,
  ): Promise<Character> {
    return this.characters.rename(id, body);
  }

  // 본문 없는 204 (Content-Type 없이 호출한다)
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', new ZodValidationPipe(CharacterIdSchema)) id: CharacterId): Promise<void> {
    await this.characters.remove(id);
  }

  // 새 불변 버전 발행 (baseVersionNo + 1). 기준 버전이 현재 버전과 다르면 409
  @Post(':id/versions')
  @HttpCode(HttpStatus.CREATED)
  @ZodResponse(CharacterSchema)
  async publishVersion(
    @Param('id', new ZodValidationPipe(CharacterIdSchema)) id: CharacterId,
    @Body(new ZodValidationPipe(PublishCharacterVersionRequestSchema)) body: PublishCharacterVersionInput,
  ): Promise<Character> {
    return this.characters.publishVersion(id, body);
  }
}
