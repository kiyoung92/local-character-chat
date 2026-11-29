import type { ReactNode } from 'react';

import { cn } from '../lib/utils';

interface EmptyStateProps {
  readonly title: string;
  readonly description?: string;
  // 다음 행동(링크/버튼). 없으면 문구만 보여준다.
  readonly action?: ReactNode;
  readonly className?: string;
}

// 목록이 비었거나 아직 준비되지 않은 화면의 안내 블록
export function EmptyState({ title, description, action, className }: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        'flex flex-col items-start gap-3 rounded-lg border border-dashed border-border bg-card p-6 text-card-foreground',
        className,
      )}
    >
      <p className="m-0 font-semibold">{title}</p>
      {description === undefined ? null : <p className="m-0 text-sm text-muted-foreground">{description}</p>}
      {action}
    </div>
  );
}
