import { PersonaIdSchema } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import {
  PREVIEW_DISPLAY_LENGTH,
  formatDateTime,
  isModelSelectable,
  modelOptionLabel,
  selectableChatModels,
  sessionDisplayTitle,
  sessionMacroValues,
  sessionPreviewText,
} from '../src/features/sessions/display';
import {
  alternateGreetingLabel,
  deleteSessionQuestion,
  modelChangedStatus,
  sessionDeletedStatus,
  unknownModelLabel,
} from '../src/features/sessions/messages';
import { makeModelItem, makeModels, makeSession } from './support';

// 대화 화면의 순수 표시 함수 (AC22, AC25, AC26, AC28, AC31)

const koFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

describe('formatDateTime / sessionDisplayTitle (기본 제목 형식)', () => {
  const createdAt = '2026-03-04T05:06:07.000Z';

  it('formatDateTime은 ko-KR dateStyle medium + timeStyle short 형식이다', () => {
    expect(formatDateTime(createdAt)).toBe(koFormat.format(new Date(createdAt)));
  });

  it('제목이 비어 있으면 "<캐릭터 이름> · <생성 시각>"이다', () => {
    expect(sessionDisplayTitle('', '예시 캐릭터', createdAt)).toBe(`예시 캐릭터 · ${koFormat.format(new Date(createdAt))}`);
  });

  it('공백만 있는 제목도 비어 있는 것으로 보아 기본 제목을 쓴다', () => {
    expect(sessionDisplayTitle('   \t', '예시 캐릭터', createdAt)).toBe(`예시 캐릭터 · ${koFormat.format(new Date(createdAt))}`);
  });

  it('제목이 있으면 앞뒤 공백을 제거해 그대로 보여준다 (캐릭터 이름을 붙이지 않는다)', () => {
    expect(sessionDisplayTitle('  나의 대화  ', '예시 캐릭터', createdAt)).toBe('나의 대화');
  });

  it('제목의 {{char}} 같은 매크로는 치환하지 않는다 (제목은 원문 그대로 표시)', () => {
    expect(sessionDisplayTitle('{{char}}와의 대화', '예시 캐릭터', createdAt)).toBe('{{char}}와의 대화');
  });
});

describe('sessionMacroValues ({{char}}/{{user}} 값)', () => {
  it('{{char}}는 현재 캐릭터 이름, {{user}}는 페르소나 이름이다', () => {
    const session = makeSession({
      character: { name: '현재 이름' },
      persona: { id: PersonaIdSchema.parse(globalThis.crypto.randomUUID()), name: '예시 페르소나' },
    });

    expect(sessionMacroValues(session)).toEqual({ char: '현재 이름', user: '예시 페르소나' });
  });

  it('페르소나가 없으면 고정 버전 언어가 ko일 때 "사용자"이다', () => {
    const session = makeSession({ persona: null, characterVersion: { lang: 'ko' } });

    expect(sessionMacroValues(session).user).toBe('사용자');
  });

  it('페르소나가 없으면 ko가 아닌 언어(en, ja)는 "User"이다', () => {
    expect(sessionMacroValues(makeSession({ persona: null, characterVersion: { lang: 'en' } })).user).toBe('User');
    expect(sessionMacroValues(makeSession({ persona: null, characterVersion: { lang: 'ja' } })).user).toBe('User');
  });
});

describe('sessionPreviewText (치환 후 120자)', () => {
  const values = { char: '봄이', user: '여름' };

  it('메시지가 없으면 null이다', () => {
    expect(sessionPreviewText(null, values)).toBeNull();
  });

  it('길이 상수는 120이다', () => {
    expect(PREVIEW_DISPLAY_LENGTH).toBe(120);
  });

  it('{{char}}/{{user}}를 (대소문자 구분 없이) 치환한다', () => {
    expect(sessionPreviewText('안녕 {{user}}, 나는 {{CHAR}}야. {{User}}!', values)).toBe('안녕 여름, 나는 봄이야. 여름!');
  });

  it('치환한 뒤의 길이로 자른다: 원문이 120자를 넘어도 치환 결과가 120자 이하면 자르지 않는다', () => {
    // 원문: '{{char}}' 8자 x 15 = 120자는 넘지 않지만, 치환하면 짧아진다. 원문 길이 > 120 이 되도록 17번 반복한다
    const raw = '{{char}}'.repeat(17);
    expect(Array.from(raw).length).toBeGreaterThan(PREVIEW_DISPLAY_LENGTH);
    const result = sessionPreviewText(raw, values);
    // 치환 결과 '봄이' x 17 = 34자: 자르지 않고 "…"도 붙지 않는다
    expect(result).toBe('봄이'.repeat(17));
  });

  it('치환 결과가 120자를 넘으면 앞 120자(코드 포인트)만 보여주고 "…"을 붙인다', () => {
    const raw = `{{user}}${'가'.repeat(200)}`;
    const result = sessionPreviewText(raw, values);
    expect(result).toBe(`여름${'가'.repeat(118)}…`);
    expect(Array.from(result ?? '').length).toBe(PREVIEW_DISPLAY_LENGTH + 1);
  });

  it('정확히 120자인 치환 결과는 그대로이다 (경계)', () => {
    const raw = `{{char}}${'가'.repeat(118)}`;
    expect(sessionPreviewText(raw, values)).toBe(`봄이${'가'.repeat(118)}`);
  });

  it('코드 포인트 단위로 자른다 (이모지를 반으로 가르지 않는다)', () => {
    const raw = `${'가'.repeat(119)}😀나다라`;
    expect(sessionPreviewText(raw, values)).toBe(`${'가'.repeat(119)}😀…`);
  });

  it('치환된 이름 안의 매크로는 다시 치환하지 않는다 (한 번만 치환)', () => {
    expect(sessionPreviewText('{{user}}', { char: '봄이', user: '{{char}}' })).toBe('{{char}}');
  });

  it('HTML은 해석하지 않고 문자 그대로 둔다', () => {
    expect(sessionPreviewText('<b>{{char}}</b>', values)).toBe('<b>봄이</b>');
  });
});

describe('모델 선택 규칙 (AC22)', () => {
  it('selectableChatModels는 chat 프로필 중 chat 용도가 있는 것만 남긴다 (embed, summarize 전용 제외)', () => {
    const models = makeModels();

    const ids = selectableChatModels(models.items).map((item) => item.profileId);

    expect(ids).toEqual(['qwen3-8b', 'exaone-3.5-7.8b']);
  });

  it('isModelSelectable: installed false만 고를 수 없고, true/null은 고를 수 있다', () => {
    expect(isModelSelectable(makeModelItem({ installed: true }))).toBe(true);
    expect(isModelSelectable(makeModelItem({ installed: null }))).toBe(true);
    expect(isModelSelectable(makeModelItem({ installed: false }))).toBe(false);
  });

  it('modelOptionLabel: 기본 모델은 "(기본)", 미설치는 "(미설치)", 둘 다면 둘 다 붙인다', () => {
    const models = makeModels();
    const [installedDefault, uninstalled] = models.items;
    if (installedDefault === undefined || uninstalled === undefined) {
      throw new Error('fixture items missing');
    }

    expect(modelOptionLabel(installedDefault, models.defaultChatProfileId)).toBe('qwen3-8b (기본)');
    expect(modelOptionLabel(uninstalled, models.defaultChatProfileId)).toBe('exaone-3.5-7.8b (미설치)');
    expect(modelOptionLabel({ ...installedDefault, installed: false }, models.defaultChatProfileId)).toBe('qwen3-8b (기본) (미설치)');
    // 설치 여부를 모르면(null) 표시를 붙이지 않는다
    expect(modelOptionLabel({ ...installedDefault, installed: null }, models.defaultChatProfileId)).toBe('qwen3-8b (기본)');
  });

  it('"(기본)"은 isDefault가 아니라 defaultChatProfileId 기준이다', () => {
    const models = makeModels();
    const [first, second] = models.items;
    if (first === undefined || second === undefined) {
      throw new Error('fixture items missing');
    }

    expect(modelOptionLabel({ ...second, installed: true }, second.profileId)).toBe('exaone-3.5-7.8b (기본)');
    expect(modelOptionLabel({ ...first, isDefault: true }, second.profileId)).toBe('qwen3-8b');
  });
});

describe('문구 함수', () => {
  it('대체 인사 번호, 모델 변경 상태, 알 수 없는 모델, 삭제 문구', () => {
    expect(alternateGreetingLabel(2)).toBe('대체 인사 2');
    expect(modelChangedStatus('exaone-3.5-7.8b')).toBe('다음 응답부터 exaone-3.5-7.8b을 사용합니다');
    expect(unknownModelLabel('old-model')).toBe('알 수 없는 모델 (old-model)');
    expect(deleteSessionQuestion('나의 대화')).toBe('‘나의 대화’ 대화를 삭제할까요?');
    expect(sessionDeletedStatus('나의 대화')).toBe('‘나의 대화’ 대화를 삭제했습니다.');
  });
});
