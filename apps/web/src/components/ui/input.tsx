// shadcn/ui Input을 직접 옮겨 적었다 (https://ui.shadcn.com, MIT).
// 변경점: 프로젝트 토큰과 포커스 링 규칙(3px 외곽선 + 2px 간격)에 맞췄고, aria-invalid일 때 테두리를 destructive 색으로 바꾼다.
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils';

export function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="input"
      type={type}
      className={cn(
        'min-h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-foreground placeholder:text-muted-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-75 aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  );
}
