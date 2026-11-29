import { Link } from '@tanstack/react-router';
import type { CharacterId } from '@lcc/shared';

import { PlaceholderPage } from '../../components/PlaceholderPage';
import { buttonVariants } from '../../components/ui/button';

interface CharacterDetailPageProps {
  readonly characterId: CharacterId;
}

export function CharacterDetailPage({ characterId }: CharacterDetailPageProps) {
  return (
    <PlaceholderPage title="캐릭터 상세">
      <p className="m-0">
        <Link
          to="/characters/$id/edit"
          params={{ id: characterId }}
          className={buttonVariants({ variant: 'link', size: 'sm' })}
        >
          캐릭터 편집
        </Link>
      </p>
    </PlaceholderPage>
  );
}
