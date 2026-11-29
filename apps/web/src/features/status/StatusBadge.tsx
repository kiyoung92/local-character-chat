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

export function StatusBadge({ tone, label }: StatusBadgeProps) {
  return (
    <span className={`status-badge status-badge--${tone}`}>
      <span className="status-badge__symbol" aria-hidden="true">
        {TONE_SYMBOLS[tone]}
      </span>
      {label}
    </span>
  );
}
