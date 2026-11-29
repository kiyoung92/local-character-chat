import type { SessionId } from '@lcc/shared';

import { PlaceholderPage } from '../../components/PlaceholderPage';

interface SessionPageProps {
  readonly sessionId: SessionId;
}

export function SessionPage({ sessionId }: SessionPageProps) {
  return (
    <PlaceholderPage title="대화">
      <p className="m-0 text-sm text-muted-foreground">
        대화 ID: <code>{sessionId}</code>
      </p>
    </PlaceholderPage>
  );
}
