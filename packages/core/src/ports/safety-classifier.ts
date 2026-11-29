import type { Result } from '@lcc/shared';

import type { PortError } from './errors.js';
import type { SafetyCategory } from './safety-filter.js';

// 선택형 안전 분류 모델 포트 (기본 끄기)

export interface SafetyLabel {
  readonly category: SafetyCategory;
  // 0..1
  readonly score: number;
}

export interface SafetyClassification {
  readonly model: string;
  readonly labels: readonly SafetyLabel[];
}

export interface SafetyClassifier {
  classify(text: string, signal: AbortSignal): Promise<Result<SafetyClassification, PortError>>;
}
