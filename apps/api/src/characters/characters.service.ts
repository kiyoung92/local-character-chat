import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { TokenEstimator } from '@lcc/adapters';
import type { CurrentUser } from '@lcc/core';
import type {
  CharacterPublishError,
  CharacterRecord,
  CharacterRepository,
  CharacterSummaryRecord,
  CharacterVersionRecord,
} from '@lcc/db';
import { API_ERROR_CODES, assertNever, CHARACTER_DEFINITION_TOKEN_BUDGET } from '@lcc/shared';
import type {
  Character,
  CharacterId,
  CharacterListResponse,
  CharacterSummary,
  CharacterTokenEstimate,
  CharacterTokenEstimateInput,
  CharacterVersion,
  CreateCharacterInput,
  PublishCharacterVersionInput,
  UpdateCharacterInput,
} from '@lcc/shared';

import { ApiHttpException } from '../common/api-http.exception.js';
import { CURRENT_USER } from '../infra/current-user.module.js';
import { TOKEN_ESTIMATOR } from '../tokenizer/token-estimator.module.js';
import { buildCharacterDefinitionText } from './character-definition-text.js';

export const CHARACTER_REPOSITORY = Symbol('CHARACTER_REPOSITORY');

export const CHARACTER_NOT_FOUND_MESSAGE = 'Character not found';
export const CHARACTER_VERSION_CONFLICT_MESSAGE = 'Character version is out of date';

function toVersion(record: CharacterVersionRecord): CharacterVersion {
  return {
    id: record.id,
    versionNo: record.versionNo,
    lang: record.lang,
    description: record.description,
    personality: record.personality,
    scenario: record.scenario,
    greeting: record.greeting,
    alternateGreetings: [...record.alternateGreetings],
    exampleDialogs: [...record.exampleDialogs],
    systemPrompt: record.systemPrompt,
    postHistoryInstructions: record.postHistoryInstructions,
    createdAt: record.createdAt.toISOString(),
  };
}

function toCharacter(record: CharacterRecord): Character {
  return {
    id: record.id,
    name: record.name,
    sessionCount: record.sessionCount,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    currentVersion: toVersion(record.currentVersion),
  };
}

function toSummary(record: CharacterSummaryRecord): CharacterSummary {
  return {
    id: record.id,
    name: record.name,
    descriptionPreview: record.descriptionPreview,
    lang: record.lang,
    versionNo: record.versionNo,
    updatedAt: record.updatedAt.toISOString(),
  };
}

function toHttpException(error: CharacterPublishError): ApiHttpException {
  switch (error.kind) {
    case 'not_found':
      return new ApiHttpException(HttpStatus.NOT_FOUND, API_ERROR_CODES.NOT_FOUND, CHARACTER_NOT_FOUND_MESSAGE);
    case 'version_conflict':
      // details 없음: 클라이언트는 최신 캐릭터를 다시 불러와 비교한다
      return new ApiHttpException(HttpStatus.CONFLICT, API_ERROR_CODES.CONFLICT, CHARACTER_VERSION_CONFLICT_MESSAGE);
    default:
      return assertNever(error);
  }
}

// 저장소 Result를 API DTO 또는 ApiHttpException으로 바꾼다. 모든 작업은 현재 사용자로 스코프한다.
@Injectable()
export class CharactersService {
  constructor(
    @Inject(CHARACTER_REPOSITORY) private readonly repository: CharacterRepository,
    @Inject(CURRENT_USER) private readonly currentUser: CurrentUser,
    @Inject(TOKEN_ESTIMATOR) private readonly estimator: TokenEstimator,
  ) {}

  async list(): Promise<CharacterListResponse> {
    const records = await this.repository.list(this.currentUser.get());
    return { items: records.map(toSummary) };
  }

  async get(id: CharacterId): Promise<Character> {
    const result = await this.repository.get(this.currentUser.get(), id);
    if (!result.ok) {
      throw toHttpException(result.error);
    }
    return toCharacter(result.value);
  }

  async create(input: CreateCharacterInput): Promise<Character> {
    const { name, ...content } = input;
    const record = await this.repository.create(this.currentUser.get(), { name, content });
    return toCharacter(record);
  }

  async rename(id: CharacterId, input: UpdateCharacterInput): Promise<Character> {
    const { name } = input;
    if (name === undefined) {
      // UpdateCharacterRequestSchema의 refine이 막는 경우라 여기에 오지 않는다
      return this.get(id);
    }
    const result = await this.repository.rename(this.currentUser.get(), id, name);
    if (!result.ok) {
      throw toHttpException(result.error);
    }
    return toCharacter(result.value);
  }

  async publishVersion(id: CharacterId, input: PublishCharacterVersionInput): Promise<Character> {
    const { baseVersionNo, ...content } = input;
    const result = await this.repository.publishVersion(this.currentUser.get(), id, baseVersionNo, content);
    if (!result.ok) {
      throw toHttpException(result.error);
    }
    return toCharacter(result.value);
  }

  async remove(id: CharacterId): Promise<void> {
    const result = await this.repository.remove(this.currentUser.get(), id);
    if (!result.ok) {
      throw toHttpException(result.error);
    }
  }

  // 동기 CPU 작업이다 (Qwen3 토크나이저로 최대 입력 약 0.1~0.3초). 클라이언트가 디바운스/취소한다.
  estimateTokens(input: CharacterTokenEstimateInput): CharacterTokenEstimate {
    const text = buildCharacterDefinitionText(input);
    return {
      tokens: text === '' ? 0 : this.estimator.count(text),
      method: this.estimator.method,
      tokenizer: this.estimator.tokenizerId,
      budget: CHARACTER_DEFINITION_TOKEN_BUDGET,
    };
  }
}
