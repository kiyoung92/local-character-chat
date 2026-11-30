import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { selectableChatProfile } from '@lcc/adapters';
import type { CurrentUser } from '@lcc/core';
import type {
  MessageNotOnActivePath,
  SessionCreateError,
  SessionMessageRecord,
  SessionNotFound,
  SessionRecord,
  SessionRepository,
  SessionSummaryRecord,
} from '@lcc/db';
import { API_ERROR_CODES, assertNever } from '@lcc/shared';
import type {
  CreateSessionInput,
  ModelProfileId,
  ModelsConfig,
  Session,
  SessionId,
  SessionListQueryInput,
  SessionListResponse,
  SessionMessage,
  SessionMessageListResponse,
  SessionMessagesQueryInput,
  SessionSummary,
  UpdateSessionInput,
} from '@lcc/shared';

import { CHARACTER_NOT_FOUND_MESSAGE, CHARACTER_VERSION_CONFLICT_MESSAGE } from '../characters/characters.service.js';
import { ApiHttpException } from '../common/api-http.exception.js';
import { MODELS_CONFIG } from '../config/env.module.js';
import { CURRENT_USER } from '../infra/current-user.module.js';
import { PERSONA_NOT_FOUND_MESSAGE } from '../personas/personas.service.js';

export const SESSION_REPOSITORY = Symbol('SESSION_REPOSITORY');

export const SESSION_NOT_FOUND_MESSAGE = 'Session not found';
// ZodValidationPipe와 같은 400 message (details로 필드를 알려 준다)
const VALIDATION_FAILED_MESSAGE = 'Request validation failed';
export const SESSION_MODEL_NOT_SELECTABLE_MESSAGE = '대화에 사용할 수 없는 모델입니다.';
export const SESSION_GREETING_OUT_OF_RANGE_MESSAGE = '선택한 첫 인사가 이 캐릭터 버전에 없습니다.';
export const SESSION_MESSAGE_NOT_ON_PATH_MESSAGE = '이 대화의 메시지 목록에 없는 메시지입니다.';

function toSession(record: SessionRecord): Session {
  return {
    id: record.id,
    title: record.title,
    character: { id: record.character.id, name: record.character.name },
    characterVersion: {
      id: record.characterVersion.id,
      versionNo: record.characterVersion.versionNo,
      lang: record.characterVersion.lang,
    },
    persona: record.persona === null ? null : { id: record.persona.id, name: record.persona.name },
    modelProfileId: record.modelProfileId,
    greetingIndex: record.greetingIndex,
    lastActiveAt: record.lastActiveAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
  };
}

function toSummary(record: SessionSummaryRecord): SessionSummary {
  return {
    id: record.id,
    title: record.title,
    character: { id: record.character.id, name: record.character.name },
    characterVersion: {
      id: record.characterVersion.id,
      versionNo: record.characterVersion.versionNo,
      lang: record.characterVersion.lang,
    },
    persona: record.persona === null ? null : { id: record.persona.id, name: record.persona.name },
    modelProfileId: record.modelProfileId,
    lastMessagePreview: record.lastMessagePreview,
    lastActiveAt: record.lastActiveAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
  };
}

function toMessage(record: SessionMessageRecord): SessionMessage {
  return {
    id: record.id,
    parentId: record.parentId,
    role: record.role,
    content: record.content,
    status: record.status,
    modelProfileId: record.modelProfileId,
    finishReason: record.finishReason,
    errorCode: record.errorCode,
    createdAt: record.createdAt.toISOString(),
    editedAt: record.editedAt === null ? null : record.editedAt.toISOString(),
  };
}

function fieldValidationError(path: string, message: string): ApiHttpException {
  return new ApiHttpException(HttpStatus.BAD_REQUEST, API_ERROR_CODES.VALIDATION_FAILED, VALIDATION_FAILED_MESSAGE, [
    { path, message },
  ]);
}

function toHttpException(error: SessionCreateError | SessionNotFound | MessageNotOnActivePath): ApiHttpException {
  switch (error.kind) {
    case 'not_found':
      return new ApiHttpException(HttpStatus.NOT_FOUND, API_ERROR_CODES.NOT_FOUND, SESSION_NOT_FOUND_MESSAGE);
    case 'character_not_found':
      return new ApiHttpException(HttpStatus.NOT_FOUND, API_ERROR_CODES.NOT_FOUND, CHARACTER_NOT_FOUND_MESSAGE);
    case 'version_conflict':
      // details 없음: 클라이언트는 최신 캐릭터를 다시 불러온다
      return new ApiHttpException(HttpStatus.CONFLICT, API_ERROR_CODES.CONFLICT, CHARACTER_VERSION_CONFLICT_MESSAGE);
    case 'greeting_out_of_range':
      return fieldValidationError('greetingIndex', SESSION_GREETING_OUT_OF_RANGE_MESSAGE);
    case 'persona_not_found':
      return new ApiHttpException(HttpStatus.NOT_FOUND, API_ERROR_CODES.NOT_FOUND, PERSONA_NOT_FOUND_MESSAGE);
    case 'before_not_on_path':
      return fieldValidationError('before', SESSION_MESSAGE_NOT_ON_PATH_MESSAGE);
    default:
      return assertNever(error);
  }
}

// 저장소 Result를 API DTO 또는 ApiHttpException으로 바꾼다. 모든 작업은 현재 사용자로 스코프한다.
// 모델은 레지스트리(kind chat + purpose chat)로만 검증하고 설치 여부는 보지 않는다 (Ollama에 요청하지 않는다).
@Injectable()
export class SessionsService {
  constructor(
    @Inject(SESSION_REPOSITORY) private readonly repository: SessionRepository,
    @Inject(CURRENT_USER) private readonly currentUser: CurrentUser,
    @Inject(MODELS_CONFIG) private readonly models: ModelsConfig,
  ) {}

  async list(query: SessionListQueryInput): Promise<SessionListResponse> {
    const records = await this.repository.list(this.currentUser.get(), {
      characterId: query.characterId,
      limit: query.limit,
    });
    return { items: records.map(toSummary) };
  }

  async create(input: CreateSessionInput): Promise<Session> {
    const modelProfileId = this.requireSelectableModel(input.modelProfileId ?? this.models.defaults.chat);
    const result = await this.repository.create(this.currentUser.get(), {
      characterId: input.characterId,
      characterVersionNo: input.characterVersionNo,
      personaId: input.personaId,
      modelProfileId,
      greetingIndex: input.greetingIndex,
    });
    if (!result.ok) {
      throw toHttpException(result.error);
    }
    return toSession(result.value);
  }

  async get(id: SessionId): Promise<Session> {
    const result = await this.repository.get(this.currentUser.get(), id);
    if (!result.ok) {
      throw toHttpException(result.error);
    }
    return toSession(result.value);
  }

  async update(id: SessionId, input: UpdateSessionInput): Promise<Session> {
    const modelProfileId =
      input.modelProfileId === undefined ? undefined : this.requireSelectableModel(input.modelProfileId);
    const result = await this.repository.update(this.currentUser.get(), id, { title: input.title, modelProfileId });
    if (!result.ok) {
      throw toHttpException(result.error);
    }
    return toSession(result.value);
  }

  async remove(id: SessionId): Promise<void> {
    const result = await this.repository.remove(this.currentUser.get(), id);
    if (!result.ok) {
      throw toHttpException(result.error);
    }
  }

  // 활성 경로의 최신 페이지 (before가 활성 경로에 없으면 400, path before)
  async listMessages(id: SessionId, query: SessionMessagesQueryInput): Promise<SessionMessageListResponse> {
    const result = await this.repository.listActivePath(this.currentUser.get(), id, {
      before: query.before,
      limit: query.limit,
    });
    if (!result.ok) {
      throw toHttpException(result.error);
    }
    return { items: result.value.items.map(toMessage), nextBefore: result.value.nextBefore };
  }

  private requireSelectableModel(id: ModelProfileId): ModelProfileId {
    if (selectableChatProfile(this.models, id, 'chat') === undefined) {
      throw fieldValidationError('modelProfileId', SESSION_MODEL_NOT_SELECTABLE_MESSAGE);
    }
    return id;
  }
}
