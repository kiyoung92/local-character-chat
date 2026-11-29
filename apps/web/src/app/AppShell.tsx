import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { ThemeToggle } from '../theme/ThemeToggle';
import { useTheme } from '../theme/useTheme';

interface AppShellProps {
  readonly children: ReactNode;
}

// 내비게이션 링크: 현재 페이지는 라우터가 aria-current="page"를 붙이고, 같은 조건으로 굵게/밑줄 표시한다
const NAV_LINK_CLASS =
  'rounded-md px-2 py-1 text-sm text-foreground underline-offset-4 hover:underline aria-[current=page]:font-semibold aria-[current=page]:underline';

// 모든 페이지 공통 레이아웃: 헤더(제목, 주요 메뉴, 테마 토글) + 본문
export function AppShell({ children }: AppShellProps) {
  const { preference, resolved, setPreference } = useTheme();

  return (
    <div className="min-h-screen">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-border bg-card px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <h1 className="m-0 text-xl font-bold">
            <Link to="/" className="rounded-sm text-foreground no-underline">
              로컬 캐릭터 채팅
            </Link>
          </h1>
          <nav aria-label="주요 메뉴">
            <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
              <li>
                <Link to="/settings" activeOptions={{ exact: true }} className={NAV_LINK_CLASS}>
                  설정
                </Link>
              </li>
              <li>
                <Link to="/status" activeOptions={{ exact: true }} className={NAV_LINK_CLASS}>
                  상태
                </Link>
              </li>
            </ul>
          </nav>
        </div>
        <ThemeToggle preference={preference} resolved={resolved} onChange={setPreference} />
      </header>
      <main className="mx-auto max-w-[960px] p-4 sm:p-6">{children}</main>
    </div>
  );
}
