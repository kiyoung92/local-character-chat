import { macroUserName, substituteMacros } from '@lcc/shared';
import type {
  MacroValues,
  ModelListItem,
  ModelProfileId,
  SessionCharacterRef,
  SessionCharacterVersionRef,
  SessionPersonaRef,
} from '@lcc/shared';

import { excerpt } from '../characters/messages';
import { DEFAULT_MODEL_SUFFIX, UNINSTALLED_MODEL_SUFFIX } from './messages';

// 대화 화면에서 쓰는 순수 표시 함수 모음

// 목록 미리보기는 매크로를 치환한 뒤 이 길이(코드 포인트)로 자른다
export const PREVIEW_DISPLAY_LENGTH = 120;

const dateTimeFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

export function formatDateTime(iso: string): string {
  return dateTimeFormat.format(new Date(iso));
}

// 저장된 제목이 비어 있으면 "<캐릭터 이름> · <생성 시각>"을 보여 준다
export function sessionDisplayTitle(title: string, characterName: string, createdAt: string): string {
  const trimmed = title.trim();
  return trimmed === '' ? `${characterName} · ${formatDateTime(createdAt)}` : trimmed;
}

interface MacroSource {
  readonly character: SessionCharacterRef;
  readonly characterVersion: SessionCharacterVersionRef;
  readonly persona: SessionPersonaRef | null;
}

// {{char}} = 현재 캐릭터 이름, {{user}} = 페르소나 이름 (없으면 고정 버전 lang에 따른 대체 이름)
export function sessionMacroValues({ character, characterVersion, persona }: MacroSource): MacroValues {
  return { char: character.name, user: macroUserName(persona?.name ?? null, characterVersion.lang) };
}

// 목록 미리보기: 치환한 뒤 잘라서 보여 준다. 메시지가 없으면 null
export function sessionPreviewText(preview: string | null, values: MacroValues): string | null {
  return preview === null ? null : excerpt(substituteMacros(preview, values), PREVIEW_DISPLAY_LENGTH);
}

// 대화에 쓸 수 있는 모델: chat 프로필 중 chat 용도가 있는 것 (서버 selectableChatProfile과 같은 규칙)
export function selectableChatModels(items: readonly ModelListItem[]): readonly ModelListItem[] {
  return items.filter((item) => item.kind === 'chat' && item.purposes.includes('chat'));
}

// 설치되지 않은 것으로 확인된 모델만 고를 수 없다 (installed null = 알 수 없음 → 고를 수 있음)
export function isModelSelectable(item: ModelListItem): boolean {
  return item.installed !== false;
}

export function modelOptionLabel(item: ModelListItem, defaultChatProfileId: ModelProfileId): string {
  return [
    item.profileId,
    ...(item.profileId === defaultChatProfileId ? [DEFAULT_MODEL_SUFFIX] : []),
    ...(item.installed === false ? [UNINSTALLED_MODEL_SUFFIX] : []),
  ].join(' ');
}
