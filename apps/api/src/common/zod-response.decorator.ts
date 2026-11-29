import { SetMetadata } from '@nestjs/common';
import type { z } from 'zod';

// 핸들러 응답 스키마 지정. ZodResponseInterceptor가 응답 본문을 이 스키마로 검증한다.
export const ZOD_RESPONSE_SCHEMA = 'lcc:zod-response-schema';

export const ZodResponse = (schema: z.ZodType): MethodDecorator & ClassDecorator =>
  SetMetadata(ZOD_RESPONSE_SCHEMA, schema);
