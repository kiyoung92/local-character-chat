import { CHARACTER_DEFINITION_TOKEN_BUDGET, CharacterTokenEstimateRequestSchema } from '@lcc/shared';
import type { CharacterTokenEstimate } from '@lcc/shared';
import { useEffect, useMemo, useState } from 'react';

import { fetchTokenEstimate } from '../../../api/characters';
import { isTokenEstimatePayloadEmpty, tokenEstimatePayload } from './form-state';
import type { TokenEstimatePayload, TokenEstimateSource } from './form-state';

// 입력이 멈춘 뒤 이만큼 기다렸다가 추정을 요청한다
export const TOKEN_ESTIMATE_DEBOUNCE_MS = 300;

export type TokenEstimateView =
  // 추정값이 있다. pending이면 새 입력에 대한 결과를 기다리는 중이라 보여주는 값이 이전 입력 기준이다.
  // estimate가 없으면 세는 필드가 비어 요청 없이 0으로 본 경우다 (방식을 알 수 없다).
  | {
      readonly kind: 'ready';
      readonly tokens: number;
      readonly budget: number;
      readonly estimate: CharacterTokenEstimate | undefined;
      readonly pending: boolean;
    }
  // 첫 결과를 기다리는 중
  | { readonly kind: 'loading' }
  // 서버 추정 실패
  | { readonly kind: 'error' }
  // 입력 한도를 넘는 등 요청 형식이 맞지 않아 요청하지 않았다
  | { readonly kind: 'invalid' };

interface EstimateResult {
  readonly payload: TokenEstimatePayload;
  readonly estimate: CharacterTokenEstimate | undefined;
}

// 캐릭터 정의 토큰 수 추정. 디바운스 후 서버에 묻고, 새 입력이 오면 이전 요청을 취소한다 (쿼리 캐시는 쓰지 않는다).
export function useTokenEstimate({
  systemPrompt,
  description,
  personality,
  scenario,
  exampleDialogs,
}: TokenEstimateSource): TokenEstimateView {
  const payload = useMemo(
    () => tokenEstimatePayload({ systemPrompt, description, personality, scenario, exampleDialogs }),
    [systemPrompt, description, personality, scenario, exampleDialogs],
  );
  const empty = isTokenEstimatePayloadEmpty(payload);
  const valid = useMemo(() => CharacterTokenEstimateRequestSchema.safeParse(payload).success, [payload]);
  const shouldRequest = !empty && valid;

  // 가장 최근에 끝난 요청의 결과 (estimate가 undefined면 실패)
  const [result, setResult] = useState<EstimateResult | null>(null);
  // 마지막으로 성공한 추정 (새 결과를 기다리는 동안 보여준다)
  const [lastSuccess, setLastSuccess] = useState<CharacterTokenEstimate | undefined>(undefined);

  useEffect(() => {
    if (!shouldRequest) {
      return undefined;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchTokenEstimate({ ...payload, exampleDialogs: [...payload.exampleDialogs] }, controller.signal).then(
        (estimate) => {
          if (controller.signal.aborted) {
            return;
          }
          setResult({ payload, estimate });
          setLastSuccess(estimate);
        },
        () => {
          // 취소된 요청의 실패는 무시한다
          if (controller.signal.aborted) {
            return;
          }
          setResult({ payload, estimate: undefined });
        },
      );
    }, TOKEN_ESTIMATE_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [payload, shouldRequest]);

  if (empty) {
    return {
      kind: 'ready',
      tokens: 0,
      budget: lastSuccess?.budget ?? CHARACTER_DEFINITION_TOKEN_BUDGET,
      estimate: lastSuccess,
      pending: false,
    };
  }
  if (!valid) {
    return { kind: 'invalid' };
  }
  if (result?.payload === payload) {
    return result.estimate === undefined
      ? { kind: 'error' }
      : { kind: 'ready', tokens: result.estimate.tokens, budget: result.estimate.budget, estimate: result.estimate, pending: false };
  }
  return lastSuccess === undefined
    ? { kind: 'loading' }
    : { kind: 'ready', tokens: lastSuccess.tokens, budget: lastSuccess.budget, estimate: lastSuccess, pending: true };
}
