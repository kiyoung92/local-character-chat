import type { Character, Session } from '@lcc/shared';

import type { ApiDriver } from '../chat-int-support.js';

// 통합 테스트 공용: 캐릭터와 대화를 한 번에 만든다
export async function newSession(
  api: ApiDriver,
  characterOverrides: Record<string, unknown> = {},
  sessionOverrides: Record<string, unknown> = {},
): Promise<{ readonly character: Character; readonly session: Session }> {
  const character = await api.createCharacter('예시 캐릭터', characterOverrides);
  const session = await api.createSession(character, sessionOverrides);
  return { character, session };
}
