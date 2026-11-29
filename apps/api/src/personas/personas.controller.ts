import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post } from '@nestjs/common';
import {
  CreatePersonaRequestSchema,
  PersonaIdSchema,
  PersonaListResponseSchema,
  PersonaSchema,
  UpdatePersonaRequestSchema,
} from '@lcc/shared';
import type { CreatePersonaInput, Persona, PersonaId, PersonaListResponse, UpdatePersonaInput } from '@lcc/shared';

import { ZodResponse } from '../common/zod-response.decorator.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { PersonasService } from './personas.service.js';

// /api/personas. 변경 요청은 mutation guard(Origin/Sec-Fetch-Site, JSON Content-Type)를 먼저 통과해야 한다.
@Controller('personas')
export class PersonasController {
  constructor(@Inject(PersonasService) private readonly personas: PersonasService) {}

  @Get()
  @ZodResponse(PersonaListResponseSchema)
  async list(): Promise<PersonaListResponse> {
    return this.personas.list();
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ZodResponse(PersonaSchema)
  async create(@Body(new ZodValidationPipe(CreatePersonaRequestSchema)) body: CreatePersonaInput): Promise<Persona> {
    return this.personas.create(body);
  }

  @Patch(':id')
  @ZodResponse(PersonaSchema)
  async update(
    @Param('id', new ZodValidationPipe(PersonaIdSchema)) id: PersonaId,
    @Body(new ZodValidationPipe(UpdatePersonaRequestSchema)) body: UpdatePersonaInput,
  ): Promise<Persona> {
    return this.personas.update(id, body);
  }

  // 본문 없는 204 (Content-Type 없이 호출한다)
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', new ZodValidationPipe(PersonaIdSchema)) id: PersonaId): Promise<void> {
    await this.personas.remove(id);
  }
}
