import type { CharacterId } from '@lcc/shared';

import { PlaceholderPage } from '../../components/PlaceholderPage';

interface CharacterEditPageProps {
  // 편집 폼 연결 전까지는 쓰지 않지만 라우트 계약(검증된 ID 전달)을 고정한다
  readonly characterId: CharacterId;
}

export function CharacterEditPage({ characterId }: CharacterEditPageProps) {
  return (
    <PlaceholderPage title="캐릭터 편집">
      <p className="m-0 text-sm text-muted-foreground">
        캐릭터 ID: <code>{characterId}</code>
      </p>
    </PlaceholderPage>
  );
}
