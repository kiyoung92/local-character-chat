import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { HealthResponseSchema } from '@lcc/shared';
import type { HealthResponse } from '@lcc/shared';
import type { FastifyReply } from 'fastify';

import { ZodResponse } from '../common/zod-response.decorator.js';
import { HealthService } from './health.service.js';

// GET /api/health: ok|degraded -> 200, down -> 503. 두 경우 모두 본문은 HealthResponseSchema.
@Controller('health')
export class HealthController {
  constructor(@Inject(HealthService) private readonly health: HealthService) {}

  @Get()
  @ZodResponse(HealthResponseSchema)
  async get(@Res({ passthrough: true }) reply: FastifyReply): Promise<HealthResponse> {
    const result = await this.health.check();
    reply.status(result.status === 'down' ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.OK);
    return result;
  }
}
