import type { TokenEstimateView } from './useTokenEstimate';

interface TokenEstimatePanelProps {
  readonly view: TokenEstimateView;
}

const numberFormat = new Intl.NumberFormat('ko-KR');

function formatNumber(value: number): string {
  return numberFormat.format(value);
}

// 추정 방식 표시: 실제 토크나이저면 그 이름, 토크나이저 파일이 없어 근사치면 "대략적인 추정"
function basisSuffix(view: Extract<TokenEstimateView, { kind: 'ready' }>): string {
  const estimate = view.estimate;
  if (estimate === undefined) {
    return '';
  }
  switch (estimate.method) {
    case 'tokenizer':
      return estimate.tokenizer === null ? '' : ` (${estimate.tokenizer} 기준)`;
    case 'heuristic':
      return ' (대략적인 추정)';
  }
}

function summaryText(view: TokenEstimateView): string {
  switch (view.kind) {
    case 'ready':
      return `예상 토큰 ${formatNumber(view.tokens)} / ${formatNumber(view.budget)}${basisSuffix(view)}`;
    case 'loading':
      return '토큰 수를 계산하는 중…';
    case 'error':
      return '토큰 수를 계산하지 못했습니다';
    case 'invalid':
      return '입력 한도를 넘은 항목이 있어 토큰 수를 계산하지 않았습니다.';
  }
}

// 캐릭터 정의(시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화) 토큰 추정과 권장 한도 초과 경고.
// 한도를 넘어도 저장은 막지 않는다.
export function TokenEstimatePanel({ view }: TokenEstimatePanelProps) {
  const overBudget = view.kind === 'ready' && view.tokens > view.budget;
  const pending = view.kind === 'loading' || (view.kind === 'ready' && view.pending);

  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-background px-3 py-2 text-sm">
      <p className="m-0 [overflow-wrap:anywhere]" aria-busy={pending}>
        {summaryText(view)}
      </p>
      {/* 경고 영역은 항상 그려 두고 내용만 바꾼다 (스크린 리더가 새 경고를 읽는다) */}
      <div role="status" aria-live="polite" className="[overflow-wrap:anywhere] text-status-down-fg">
        {overBudget
          ? `캐릭터 정의가 권장 한도 ${formatNumber(view.budget)} 토큰을 넘습니다 (예상 ${formatNumber(view.tokens)} 토큰). 저장은 할 수 있습니다.`
          : null}
      </div>
    </div>
  );
}
