import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { CurrentUser } from '@lcc/core';
import type { PersonaRecord, PersonaRepository, PersonaRepositoryError } from '@lcc/db';
import { API_ERROR_CODES, assertNever } from '@lcc/shared';
import type {
  CreatePersonaInput,
  Persona,
  PersonaId,
  PersonaListResponse,
  UpdatePersonaInput,
} from '@lcc/shared';

import { ApiHttpException } from '../common/api-http.exception.js';
import { CURRENT_USER } from '../infra/current-user.module.js';

export const PERSONA_REPOSITORY = Symbol('PERSONA_REPOSITORY');

export const PERSONA_NOT_FOUND_MESSAGE = 'Persona not found';

function toPersona(record: PersonaRecord): Persona {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    isDefault: record.isDefault,
    sessionCount: record.sessionCount,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function toHttpException(error: PersonaRepositoryError): ApiHttpException {
  switch (error.kind) {
    case 'not_found':
      return new ApiHttpException(HttpStatus.NOT_FOUND, API_ERROR_CODES.NOT_FOUND, PERSONA_NOT_FOUND_MESSAGE);
    case 'conflict':
      return new ApiHttpException(HttpStatus.CONFLICT, API_ERROR_CODES.CONFLICT, 'Persona was changed concurrently');
    default:
      return assertNever(error);
  }
}

// 저장소 Result를 API DTO 또는 ApiHttpException으로 바꾼다. 모든 작업은 현재 사용자로 스코프한다.
@Injectable()
export class PersonasService {
  constructor(
    @Inject(PERSONA_REPOSITORY) private readonly repository: PersonaRepository,
    @Inject(CURRENT_USER) private readonly currentUser: CurrentUser,
  ) {}

  async list(): Promise<PersonaListResponse> {
    const records = await this.repository.list(this.currentUser.get());
    return { items: records.map(toPersona) };
  }

  async create(input: CreatePersonaInput): Promise<Persona> {
    const result = await this.repository.create(this.currentUser.get(), input);
    if (!result.ok) {
      throw toHttpException(result.error);
    }
    return toPersona(result.value);
  }

  async update(id: PersonaId, input: UpdatePersonaInput): Promise<Persona> {
    const result = await this.repository.update(this.currentUser.get(), id, input);
    if (!result.ok) {
      throw toHttpException(result.error);
    }
    return toPersona(result.value);
  }

  async remove(id: PersonaId): Promise<void> {
    const result = await this.repository.remove(this.currentUser.get(), id);
    if (!result.ok) {
      throw toHttpException(result.error);
    }
  }
}
