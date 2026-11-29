// 네이티브 <select>를 Input과 같은 모양으로 꾸민 기본 요소 (새 의존성 없음).
// 포커스 링 규칙(3px 외곽선 + 2px 간격)을 따르고, aria-invalid일 때 테두리를 destructive 색으로 바꾼다.
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils';

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      data-slot="select"
      className={cn(
        'min-h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-3 py-2 text-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-75 aria-busy:cursor-progress aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  );
}
