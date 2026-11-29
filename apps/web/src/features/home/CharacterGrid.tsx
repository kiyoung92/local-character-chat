import type { CharacterSummary } from '@lcc/shared';
import { Link } from '@tanstack/react-router';

import { excerpt } from '../characters/messages';

// 카드에 보여줄 설명 앞부분 길이 (코드 포인트 기준)
const CARD_PREVIEW_LENGTH = 120;

interface CharacterGridProps {
  readonly items: readonly CharacterSummary[];
  // 목록 이름 (섹션 제목 id)
  readonly labelledBy: string;
}

// 홈 캐릭터 그리드: 375px에서 1열, 768px 이상에서 2열. 긴 이름/설명은 어디서든 줄바꿈한다.
export function CharacterGrid({ items, labelledBy }: CharacterGridProps) {
  return (
    <ul aria-labelledby={labelledBy} className="m-0 grid list-none grid-cols-1 gap-3 p-0 md:grid-cols-2">
      {items.map((character) => (
        <li key={character.id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-4 text-card-foreground">
          <h3 className="m-0 min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">
            <Link
              to="/characters/$id"
              params={{ id: character.id }}
              className="rounded-sm text-foreground underline-offset-4 hover:underline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {character.name}
            </Link>
          </h3>
          {character.descriptionPreview === '' ? (
            <p className="m-0 text-sm text-muted-foreground">설명이 없습니다.</p>
          ) : (
            <p className="m-0 whitespace-pre-line text-sm text-muted-foreground [overflow-wrap:anywhere]">
              {excerpt(character.descriptionPreview, CARD_PREVIEW_LENGTH)}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
