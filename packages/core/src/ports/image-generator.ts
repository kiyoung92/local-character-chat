import type { ModelProfileId, Result } from '@lcc/shared';

import type { PortError } from './errors.js';

// 이미지 생성 포트 (로컬: mflux CLI 서브프로세스, 프로덕션: HttpImageGenerator)

export interface ImageGenerationRequest {
  readonly profileId: ModelProfileId;
  readonly prompt: string;
  readonly negativePrompt: string | null;
  // 한 번 로딩으로 seed마다 한 장씩 생성한다
  readonly seeds: readonly number[];
  readonly steps: number;
  readonly width: number;
  readonly height: number;
}

export interface GeneratedImage {
  readonly seed: number;
  readonly mime: 'image/png';
  readonly bytes: Uint8Array;
}

export interface ImageProcessFailedError {
  readonly kind: 'process_failed';
  readonly message: string;
  readonly exitCode: number | null;
  readonly signalName: string | null;
}

export type ImageGeneratorError = PortError | ImageProcessFailedError;

export type ImageGeneratorAvailability =
  | { readonly status: 'available' }
  | { readonly status: 'not-installed'; readonly detail: string }
  | { readonly status: 'disabled'; readonly detail: string };

export interface ImageGenerator {
  generate(
    request: ImageGenerationRequest,
    signal: AbortSignal,
  ): Promise<Result<readonly GeneratedImage[], ImageGeneratorError>>;
  availability(signal: AbortSignal): Promise<ImageGeneratorAvailability>;
}
