import { z } from 'zod';

import { ChatProfilePurposeSchema } from './config/models.schema.js';
import { OLLAMA_MODEL_KINDS } from './health.js';
import { ModelProfileIdSchema } from './ids.js';

// GET /api/models 응답 계약. 레지스트리(config/models.yaml)의 Ollama 프로필과 설치 여부를 돌려준다.
// Ollama에 연결할 수 없어도 200이며, 이때 ollama.status는 'down'이고 모든 installed는 null(알 수 없음)이다.

export const MODEL_OLLAMA_STATUSES = ['up', 'down'] as const;
export const ModelOllamaStatusSchema = z.enum(MODEL_OLLAMA_STATUSES);
export type ModelOllamaStatus = z.infer<typeof ModelOllamaStatusSchema>;

export const ModelListItemSchema = z.object({
  profileId: ModelProfileIdSchema,
  model: z.string().min(1),
  kind: z.enum(OLLAMA_MODEL_KINDS),
  // chat 프로필의 용도. embed 프로필은 []
  purposes: z.array(ChatProfilePurposeSchema).readonly(),
  // null = Ollama 장애로 확인하지 못함
  installed: z.boolean().nullable(),
  // /api/health와 같은 뜻: defaults.chat|summarize|embed 중 하나가 이 프로필을 가리킨다
  isDefault: z.boolean(),
});
export type ModelListItem = z.infer<typeof ModelListItemSchema>;

export const ModelListResponseSchema = z.object({
  ollama: z.object({ status: ModelOllamaStatusSchema }),
  // 새 대화의 기본 모델 (UI의 "(기본)" 표시는 isDefault가 아니라 이 값을 쓴다)
  defaultChatProfileId: ModelProfileIdSchema,
  items: z.array(ModelListItemSchema).readonly(),
});
export type ModelListResponse = z.infer<typeof ModelListResponseSchema>;
