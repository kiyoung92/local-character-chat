// shadcn/ui Textarea를 직접 옮겨 적었다 (https://ui.shadcn.com, MIT).
// 변경점: Input과 같은 토큰/포커스 링 규칙을 쓰고, 세로 크기 조절만 허용한다.
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils';

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'min-h-24 w-full min-w-0 resize-y rounded-md border border-input bg-background px-3 py-2 text-foreground placeholder:text-muted-foreground focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-75 aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  );
}
