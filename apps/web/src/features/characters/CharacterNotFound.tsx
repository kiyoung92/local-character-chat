import { Link } from '@tanstack/react-router';

import { buttonVariants } from '../../components/ui/button';

// 상세/편집에서 API가 404를 돌려준 경우 (삭제되었거나 없는 캐릭터). 전역 404 화면과 달리 컴포넌트 안에서 보여준다.
export function CharacterNotFound() {
  return (
    <section aria-labelledby="character-not-found-title" className="flex flex-col items-start gap-4">
      <h2 id="character-not-found-title" className="m-0 text-2xl font-bold">
        캐릭터를 찾을 수 없습니다
      </h2>
      <p className="m-0 text-muted-foreground">삭제되었거나 존재하지 않는 캐릭터입니다.</p>
      <Link to="/" className={buttonVariants({ variant: 'outline' })}>
        홈으로 이동
      </Link>
    </section>
  );
}
