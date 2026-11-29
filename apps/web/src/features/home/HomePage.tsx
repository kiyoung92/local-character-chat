import { Link } from '@tanstack/react-router';

import { EmptyState } from '../../components/EmptyState';
import { buttonVariants } from '../../components/ui/button';

// 홈: 캐릭터 목록과 최근 대화 (M1 이후 데이터 연결 전까지는 빈 상태만 보여준다)
export function HomePage() {
  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="home-characters-title" className="flex flex-col gap-3">
        <h2 id="home-characters-title" className="m-0 text-2xl font-bold">
          캐릭터
        </h2>
        <EmptyState
          title="아직 캐릭터가 없습니다"
          description="첫 캐릭터를 만들어 대화를 시작해 보세요."
          action={
            <Link to="/characters/new" className={buttonVariants()}>
              캐릭터 만들기
            </Link>
          }
        />
      </section>
      <section aria-labelledby="home-sessions-title" className="flex flex-col gap-3">
        <h2 id="home-sessions-title" className="m-0 text-2xl font-bold">
          최근 대화
        </h2>
        <EmptyState title="아직 대화가 없습니다." />
      </section>
    </div>
  );
}
