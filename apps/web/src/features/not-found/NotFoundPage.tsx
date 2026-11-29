import { Link } from '@tanstack/react-router';

import { buttonVariants } from '../../components/ui/button';

// 일치하는 라우트가 없거나 경로의 ID 형식이 잘못된 경우 (데이터 요청 없음)
export function NotFoundPage() {
  return (
    <section aria-labelledby="not-found-title" className="flex flex-col items-start gap-4">
      <h2 id="not-found-title" className="m-0 text-2xl font-bold">
        페이지를 찾을 수 없습니다
      </h2>
      <p className="m-0 text-muted-foreground">주소가 잘못되었거나 더 이상 존재하지 않는 페이지입니다.</p>
      <Link to="/" className={buttonVariants({ variant: 'outline' })}>
        홈으로 이동
      </Link>
    </section>
  );
}
