import type { CharacterId } from '@lcc/shared';

import { isNotFoundError, useCharacterQuery } from '../../api/characters';
import { CharacterLoadError } from './CharacterLoadError';
import { CharacterNotFound } from './CharacterNotFound';
import { CharacterEditor } from './editor/CharacterEditor';
import { LOADING_MESSAGE } from './messages';

interface CharacterEditPageProps {
  readonly characterId: CharacterId;
}

// 캐릭터 편집. 데이터를 받기 전에는 빈 폼을 그리지 않는다.
// 편집기는 id로 key를 주어, 처음 받은 데이터로 기준(baseVersionNo)을 잡은 뒤 백그라운드 재조회에 흔들리지 않게 한다.
export function CharacterEditPage({ characterId }: CharacterEditPageProps) {
  const { data, error, isFetching, refetch } = useCharacterQuery(characterId);

  if (data === undefined) {
    if (isNotFoundError(error)) {
      return <CharacterNotFound />;
    }
    if (error === null) {
      return <p className="m-0 text-muted-foreground">{LOADING_MESSAGE}</p>;
    }
    return (
      <CharacterLoadError
        retrying={isFetching}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }

  return <CharacterEditor key={characterId} character={data} />;
}
