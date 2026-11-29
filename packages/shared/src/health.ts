import { z } from 'zod';

import { ModelProfileIdSchema } from './ids.js';

// GET /api/health 응답 계약. 200(ok|degraded)과 503(down) 모두 이 스키마를 따른다.

export const HEALTH_STATUSES = ['ok', 'degraded', 'down'] as const;
export const HealthStatusSchema = z.enum(HEALTH_STATUSES);
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

// 프로브 실패 코드. message는 짧게 정제된 문자열이며 DSN/자격 증명/스택을 담지 않는다.
export const HEALTH_ERROR_CODES = ['TIMEOUT', 'CONNECTION_FAILED', 'INVALID_RESPONSE', 'UNKNOWN'] as const;
export const HealthErrorCodeSchema = z.enum(HEALTH_ERROR_CODES);
export type HealthErrorCode = z.infer<typeof HealthErrorCodeSchema>;

export const HealthErrorSchema = z.object({
  code: HealthErrorCodeSchema,
  message: z.string(),
});
export type HealthError = z.infer<typeof HealthErrorSchema>;

const LatencyMsSchema = z.number().nonnegative();

export const ComponentUpSchema = z.object({
  status: z.literal('up'),
  latencyMs: LatencyMsSchema,
});
export type ComponentUp = z.infer<typeof ComponentUpSchema>;

export const ComponentDownSchema = z.object({
  status: z.literal('down'),
  latencyMs: LatencyMsSchema,
  error: HealthErrorSchema,
});
export type ComponentDown = z.infer<typeof ComponentDownSchema>;

export const ComponentHealthSchema = z.discriminatedUnion('status', [ComponentUpSchema, ComponentDownSchema]);
export type ComponentHealth = z.infer<typeof ComponentHealthSchema>;

export const OLLAMA_MODEL_KINDS = ['chat', 'embed'] as const;

export const OllamaModelStatusSchema = z.object({
  profileId: ModelProfileIdSchema,
  model: z.string().min(1),
  kind: z.enum(OLLAMA_MODEL_KINDS),
  installed: z.boolean(),
  isDefault: z.boolean(),
});
export type OllamaModelStatus = z.infer<typeof OllamaModelStatusSchema>;

export const OllamaUpSchema = ComponentUpSchema.extend({
  version: z.string().min(1),
  models: z.array(OllamaModelStatusSchema),
});
export type OllamaUp = z.infer<typeof OllamaUpSchema>;

export const OllamaHealthSchema = z.discriminatedUnion('status', [OllamaUpSchema, ComponentDownSchema]);
export type OllamaHealth = z.infer<typeof OllamaHealthSchema>;

// 선택 기능(리랭커, 이미지 생성기) 상태. M0에서는 전체 상태 집계에 영향을 주지 않는다.
export const OPTIONAL_COMPONENT_STATUSES = ['disabled', 'not-installed', 'up', 'down'] as const;
export const OptionalComponentStatusSchema = z.enum(OPTIONAL_COMPONENT_STATUSES);
export type OptionalComponentStatus = z.infer<typeof OptionalComponentStatusSchema>;

export const OptionalComponentHealthSchema = z.object({
  status: OptionalComponentStatusSchema,
  provider: z.string().min(1),
  detail: z.string().optional(),
});
export type OptionalComponentHealth = z.infer<typeof OptionalComponentHealthSchema>;

export const HealthComponentsSchema = z.object({
  postgres: ComponentHealthSchema,
  kafka: ComponentHealthSchema,
  ollama: OllamaHealthSchema,
  reranker: OptionalComponentHealthSchema,
  imageGenerator: OptionalComponentHealthSchema,
});
export type HealthComponents = z.infer<typeof HealthComponentsSchema>;

export const HealthResponseSchema = z.object({
  status: HealthStatusSchema,
  checkedAt: z.iso.datetime({ offset: true }),
  components: HealthComponentsSchema,
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
