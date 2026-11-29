// shadcn/ui의 cn 헬퍼를 그대로 옮겼다 (https://ui.shadcn.com, MIT).
// clsx로 조건부 클래스를 합치고 tailwind-merge로 충돌하는 Tailwind 유틸리티를 정리한다.
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { ClassValue } from 'clsx';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
