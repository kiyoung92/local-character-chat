import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { EmptyState } from './EmptyState';
import { buttonVariants } from './ui/button';

interface PlaceholderPageProps {
  readonly title: string;
  // 제목 아래 추가 링크 등 (선택)
  readonly children?: ReactNode;
}

// 아직 구현되지 않은 화면의 공통 틀: 제목 + "준비 중" 안내 + 홈 링크
export function PlaceholderPage({ title, children }: PlaceholderPageProps) {
  return (
    <section aria-labelledby="placeholder-page-title" className="flex flex-col gap-4">
      <h2 id="placeholder-page-title" className="m-0 text-2xl font-bold">
        {title}
      </h2>
      {children}
      <EmptyState
        title="준비 중"
        description="이 화면은 아직 준비 중입니다."
        action={
          <Link to="/" className={buttonVariants({ variant: 'outline' })}>
            홈으로 이동
          </Link>
        }
      />
    </section>
  );
}
