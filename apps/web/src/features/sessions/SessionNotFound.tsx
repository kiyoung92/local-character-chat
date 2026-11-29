import { Link } from '@tanstack/react-router';

import { buttonVariants } from '../../components/ui/button';
import { GO_HOME_LABEL, SESSION_NOT_FOUND_DESCRIPTION, SESSION_NOT_FOUND_TITLE } from './messages';

// 대화 화면에서 API가 404를 돌려준 경우 (삭제되었거나 없는 대화, 또는 캐릭터가 삭제된 대화)
export function SessionNotFound() {
  return (
    <section aria-labelledby="session-not-found-title" className="flex flex-col items-start gap-4">
      <h2 id="session-not-found-title" className="m-0 text-2xl font-bold">
        {SESSION_NOT_FOUND_TITLE}
      </h2>
      <p className="m-0 text-muted-foreground">{SESSION_NOT_FOUND_DESCRIPTION}</p>
      <Link to="/" className={buttonVariants({ variant: 'outline' })}>
        {GO_HOME_LABEL}
      </Link>
    </section>
  );
}
