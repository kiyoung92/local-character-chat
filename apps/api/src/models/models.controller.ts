import { Controller, Get, Inject } from '@nestjs/common';
import { ModelListResponseSchema } from '@lcc/shared';
import type { ModelListResponse } from '@lcc/shared';

import { ZodResponse } from '../common/zod-response.decorator.js';
import { ModelsService } from './models.service.js';

// GET /api/models: Ollama가 내려가 있어도 200 (ollama.status 'down', installed null)
@Controller('models')
export class ModelsController {
  constructor(@Inject(ModelsService) private readonly models: ModelsService) {}

  @Get()
  @ZodResponse(ModelListResponseSchema)
  async list(): Promise<ModelListResponse> {
    return this.models.list();
  }
}
