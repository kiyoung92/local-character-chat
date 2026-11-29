import { cn } from '../../lib/utils';
import type { StatusTone } from './labels';

interface StatusBadgeProps {
  readonly tone: StatusTone;
  readonly label: string;
}

// 상태 배지: 텍스트 라벨 + 톤 색상 + 모양 기호 (색만으로 구분하지 않는다)
const TONE_SYMBOLS: Record<StatusTone, string> = {
  ok: '●',
  warn: '▲',
  down: '■',
  neutral: '○',
};

// 톤별 글자/배경 색 (토큰은 styles.css의 --status-*)
const TONE_CLASSES: Record<StatusTone, string> = {
  ok: 'bg-status-ok-bg text-status-ok-fg',
  warn: 'bg-status-warn-bg text-status-warn-fg',
  down: 'bg-status-down-bg text-status-down-fg',
  neutral: 'bg-status-neutral-bg text-status-neutral-fg',
};

// 상태 페이지가 오래된 응답을 보여주는 중이면(group data-stale="true") 테두리를 점선으로 바꾼다
export function StatusBadge({ tone, label }: StatusBadgeProps) {
  return (
    <span
      data-slot="status-badge"
      data-tone={tone}
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-current px-2.5 py-0.5 text-sm font-semibold group-data-[stale=true]:border-dashed',
        TONE_CLASSES[tone],
      )}
    >
      <span className="text-[0.75em]" aria-hidden="true">
        {TONE_SYMBOLS[tone]}
      </span>
      {label}
    </span>
  );
}
