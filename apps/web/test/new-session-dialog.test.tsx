import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  apiErrorResponse,
  asButton,
  deferred,
  jsonResponse,
  makeCharacter,
  makeModels,
  makeModelsOllamaDown,
  makePersona,
  renderAppAt,
  stubAppApi,
} from './support';
import type { AppApiOptions, CharacterOverrides } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 새 대화 대화상자 (AC22, AC23, AC24, AC29 포커스): 페르소나/모델/첫 인사 선택, 한 번 누르면 정확히 한 번의 POST,
// 요청 중 aria-disabled/aria-busy, 409/404/400 오류 처리와 다시 불러오기, 성공 시 대화 화면으로 이동

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

function asSelect(element: HTMLElement): HTMLSelectElement {
  if (!(element instanceof HTMLSelectElement)) {
    throw new Error('element is not a select');
  }
  return element;
}

function dialogElement(): HTMLElement {
  return screen.getByRole('dialog', { name: '새 대화' });
}

function personaSelect(): HTMLSelectElement {
  return asSelect(within(dialogElement()).getByRole('combobox', { name: '페르소나' }));
}

function modelSelect(): HTMLSelectElement {
  return asSelect(within(dialogElement()).getByRole('combobox', { name: '모델' }));
}

function startButton(): HTMLButtonElement {
  return asButton(within(dialogElement()).getByRole('button', { name: /^(대화 시작|시작하는 중…)$/ }));
}

function cancelButton(): HTMLButtonElement {
  return asButton(within(dialogElement()).getByRole('button', { name: '취소' }));
}

function optionLabels(select: HTMLSelectElement): readonly string[] {
  return Array.from(select.options).map((option) => option.textContent);
}

function selectedLabel(select: HTMLSelectElement): string | undefined {
  return select.selectedOptions[0]?.textContent;
}

// 대화상자의 목록 불러오기가 끝나 "대화 시작"을 누를 수 있을 때까지 기다린다
async function waitUntilReady(): Promise<void> {
  await waitFor(() => {
    expect(startButton().getAttribute('aria-disabled')).toBeNull();
  });
}

interface OpenOptions {
  readonly character?: CharacterOverrides;
  readonly api?: AppApiOptions;
  // true면 불러오기가 끝나기를 기다리지 않는다
  readonly skipReady?: boolean;
  // QueryClient 기본 쿼리 옵션 덮어쓰기 (화면이 기본 재시도를 어떻게 다루는지 볼 때)
  readonly queryDefaults?: Parameters<typeof renderAppAt>[1];
}

const SESSIONS_POST = 'POST /api/sessions';

async function openDialog({ character: characterOverrides = {}, api: apiOptions = {}, skipReady = false, queryDefaults }: OpenOptions = {}) {
  const user = userEvent.setup();
  const character = makeCharacter({ name: '다이얼로그 캐릭터', ...characterOverrides });
  const api = stubAppApi([character], apiOptions);
  const rendered = await renderAppAt(`/characters/${character.id}`, queryDefaults);
  await screen.findByRole('heading', { level: 2, name: '다이얼로그 캐릭터' });
  const trigger = asButton(screen.getByRole('button', { name: '새 대화' }));
  await user.click(trigger);
  if (!skipReady) {
    await waitUntilReady();
  }
  return { user, api, character, trigger, ...rendered };
}

function creates(api: ReturnType<typeof stubAppApi>): readonly unknown[] {
  return api.mutations().filter((request) => `${request.method} ${request.path}` === SESSIONS_POST).map((request) => request.body);
}

const GREETING_CHARACTER: CharacterOverrides = {
  currentVersion: {
    lang: 'ko',
    greeting: '안녕 {{user}}, 나는 {{char}}야.',
    alternateGreetings: ['대체 하나 {{USER}}', '대체 둘 {{Char}}'],
  },
};

describe('열기와 닫기 (포커스)', () => {
  it('열기 전에는 대화상자 내용도, 페르소나/모델 요청도 없다. 열면 두 목록을 요청하고 첫 입력(페르소나)에 포커스한다', async () => {
    const user = userEvent.setup();
    const character = makeCharacter({ name: '다이얼로그 캐릭터' });
    const api = stubAppApi([character]);
    await renderAppAt(`/characters/${character.id}`);
    await screen.findByRole('heading', { level: 2, name: '다이얼로그 캐릭터' });
    await screen.findByText('아직 대화가 없습니다.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.calls().some((call) => call.includes('/api/personas') || call.includes('/api/models'))).toBe(false);

    await user.click(screen.getByRole('button', { name: '새 대화' }));

    const dialog = dialogElement();
    expect(within(dialog).getByRole('heading', { level: 2, name: '새 대화' })).toBeTruthy();
    expect(within(dialog).getByText('다이얼로그 캐릭터')).toBeTruthy();
    expect(document.activeElement).toBe(personaSelect());
    await waitUntilReady();
    expect(api.calls().filter((call) => call === 'GET /api/personas')).toHaveLength(1);
    expect(api.calls().filter((call) => call === 'GET /api/models')).toHaveLength(1);
  });

  it('"취소"로 닫으면 요청 없이 닫히고 포커스가 "새 대화" 버튼으로 돌아간다', async () => {
    const { user, api, trigger } = await openDialog();

    await user.click(cancelButton());

    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
    expect(creates(api)).toEqual([]);
  });

  it('Esc(cancel 이벤트)로 닫으면 요청 없이 닫히고 포커스가 돌아간다', async () => {
    const { api, trigger } = await openDialog();

    expect(fireEvent(dialogElement(), new Event('cancel', { cancelable: true }))).toBe(false);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
    expect(creates(api)).toEqual([]);
  });

  it('다시 열면 이전 선택이 아니라 기본값에서 시작한다', async () => {
    const persona = makePersona({ name: '고른 페르소나' });
    const { user, trigger } = await openDialog({ api: { personas: [persona] } });
    await user.selectOptions(personaSelect(), persona.id);
    expect(selectedLabel(personaSelect())).toBe('고른 페르소나');
    await user.click(cancelButton());
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    await user.click(trigger);
    await waitUntilReady();

    expect(selectedLabel(personaSelect())).toBe('페르소나 없음');
  });
});

describe('페르소나 선택 (AC22)', () => {
  it('기본 페르소나가 미리 선택되고 "페르소나 없음" 선택지가 맨 앞에 있다', async () => {
    const defaultPersona = makePersona({ name: '기본 페르소나', isDefault: true });
    const other = makePersona({ name: '다른 페르소나' });
    await openDialog({ api: { personas: [other, defaultPersona] } });

    expect(optionLabels(personaSelect())).toEqual(['페르소나 없음', '다른 페르소나', '기본 페르소나']);
    expect(personaSelect().value).toBe(defaultPersona.id);
    expect(selectedLabel(personaSelect())).toBe('기본 페르소나');
  });

  it('기본 페르소나가 없으면 "페르소나 없음"이 선택되어 있다', async () => {
    await openDialog({ api: { personas: [makePersona({ name: '일반 페르소나' })] } });

    expect(personaSelect().value).toBe('');
    expect(selectedLabel(personaSelect())).toBe('페르소나 없음');
  });

  it('"페르소나 없음"을 고르면 POST 본문의 personaId가 null이다 (서버가 기본 페르소나를 고르지 않으므로 항상 명시)', async () => {
    const defaultPersona = makePersona({ name: '기본 페르소나', isDefault: true });
    const { user, api, character } = await openDialog({ api: { personas: [defaultPersona] } });
    await user.selectOptions(personaSelect(), '');

    await user.click(startButton());

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    expect(creates(api)[0]).toEqual({
      characterId: character.id,
      characterVersionNo: 1,
      personaId: null,
      greetingIndex: 0,
      modelProfileId: 'qwen3-8b',
    });
  });

  it('기본 페르소나를 그대로 두면 그 ID가 personaId로 전송된다', async () => {
    const defaultPersona = makePersona({ name: '기본 페르소나', isDefault: true });
    const { user, api } = await openDialog({ api: { personas: [defaultPersona] } });

    await user.click(startButton());

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    expect(creates(api)[0]).toMatchObject({ personaId: defaultPersona.id });
  });

  it('페르소나 목록을 불러오지 못하면 안내를 보이고, "페르소나 없음"으로 시작할 수 있다', async () => {
    const { user, api } = await openDialog({
      api: { interceptApi: (request) => (request.path === '/api/personas' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) },
    });

    expect(within(dialogElement()).getByText('페르소나 목록을 불러오지 못했습니다.')).toBeTruthy();
    expect(personaSelect().getAttribute('aria-describedby')).not.toBeNull();
    expect(selectedLabel(personaSelect())).toBe('페르소나 없음');

    await user.click(startButton());

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    expect(creates(api)[0]).toMatchObject({ personaId: null });
  });
});

describe('페르소나 목록 재시도 (대화상자는 재시도하지 않는다)', () => {
  it('QueryClient 기본 재시도가 켜져 있어도 /api/personas 실패 뒤 곧바로 "페르소나 없음"으로 시작할 수 있고 요청은 한 번이다', async () => {
    // retry 3 + 긴 지연: 대화상자가 기본 재시도를 따르면 5초 동안 pending이라 시작 버튼이 막히고 아래 대기가 시간 초과된다
    const { user, api } = await openDialog({
      queryDefaults: { retry: 3, retryDelay: 5_000 },
      api: { interceptApi: (request) => (request.path === '/api/personas' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) },
    });

    // 오류 상태에 도달했다는 것 자체가 재시도 없이 실패로 확정됐다는 뜻이다
    expect(within(dialogElement()).getByText('페르소나 목록을 불러오지 못했습니다.')).toBeTruthy();
    expect(selectedLabel(personaSelect())).toBe('페르소나 없음');
    expect(startButton().getAttribute('aria-disabled')).toBeNull();
    expect(api.calls().filter((call) => call === 'GET /api/personas')).toHaveLength(1);

    await user.click(startButton());

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    expect(creates(api)[0]).toMatchObject({ personaId: null });
  });
});

describe('모델 선택 (AC22)', () => {
  it('chat 용도 프로필만 나열하고, 기본은 "(기본)", 미설치는 "(미설치)" + 비활성이며 pull 안내가 연결된다', async () => {
    await openDialog();

    expect(optionLabels(modelSelect())).toEqual(['qwen3-8b (기본)', 'exaone-3.5-7.8b (미설치)']);
    expect(modelSelect().value).toBe('qwen3-8b');
    const options = Array.from(modelSelect().options);
    expect(options[0]?.disabled).toBe(false);
    expect(options[1]?.disabled).toBe(true);
    const hint = within(dialogElement()).getByText('미설치 모델은 터미널에서 ollama pull <모델>로 설치할 수 있습니다.');
    expect(modelSelect().getAttribute('aria-describedby')).toContain(hint.id);
    expect(within(dialogElement()).queryByText('Ollama에 연결할 수 없어 설치 여부를 확인하지 못했습니다')).toBeNull();
  });

  it('미설치가 하나도 없으면 pull 안내를 보이지 않는다', async () => {
    const models = makeModels({
      items: makeModels().items.map((item) => ({ ...item, installed: true })),
    });
    await openDialog({ api: { models } });

    expect(optionLabels(modelSelect())).toEqual(['qwen3-8b (기본)', 'exaone-3.5-7.8b']);
    expect(within(dialogElement()).queryByText(/ollama pull/)).toBeNull();
    expect(modelSelect().getAttribute('aria-describedby')).toBeNull();
  });

  it('기본 모델이 미설치이면 고를 수 있는 첫 모델이 미리 선택된다', async () => {
    const base = makeModels();
    const models = makeModels({
      defaultChatProfileId: base.items[1]?.profileId ?? base.defaultChatProfileId,
    });
    const { user, api } = await openDialog({ api: { models } });

    expect(modelSelect().value).toBe('qwen3-8b');
    expect(optionLabels(modelSelect())).toEqual(['qwen3-8b', 'exaone-3.5-7.8b (기본) (미설치)']);

    await user.click(startButton());
    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    expect(creates(api)[0]).toMatchObject({ modelProfileId: 'qwen3-8b' });
  });

  it('고를 수 있는 모델이 하나도 없으면 시작 버튼이 aria-disabled이고 안내를 보이며 눌러도 요청하지 않는다', async () => {
    const models = makeModels({
      items: makeModels().items.map((item) => (item.kind === 'chat' ? { ...item, installed: false } : item)),
    });
    const { user, api } = await openDialog({ api: { models }, skipReady: true });
    await waitFor(() => {
      expect(within(dialogElement()).getByText(/ollama pull/)).toBeTruthy();
    });

    expect(startButton().getAttribute('aria-disabled')).toBe('true');
    await user.click(startButton());

    expect(creates(api)).toEqual([]);
    expect(dialogElement()).toBeTruthy();
  });

  it('Ollama에 연결할 수 없으면 경고를 보이고 모든 chat 모델을 고를 수 있으며 "(미설치)"는 붙지 않는다', async () => {
    const models = makeModelsOllamaDown();
    const { user, api } = await openDialog({ api: { models } });

    const warning = within(dialogElement()).getByText('Ollama에 연결할 수 없어 설치 여부를 확인하지 못했습니다');
    expect(modelSelect().getAttribute('aria-describedby')).toContain(warning.id);
    expect(optionLabels(modelSelect())).toEqual(['qwen3-8b (기본)', 'exaone-3.5-7.8b']);
    expect(Array.from(modelSelect().options).every((option) => !option.disabled)).toBe(true);
    expect(within(dialogElement()).queryByText(/ollama pull/)).toBeNull();

    await user.selectOptions(modelSelect(), 'exaone-3.5-7.8b');
    await user.click(startButton());

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    expect(creates(api)[0]).toMatchObject({ modelProfileId: 'exaone-3.5-7.8b' });
  });

  it('설치된 다른 모델을 고르면 그 모델이 POST 본문의 modelProfileId로 전송된다', async () => {
    const models = makeModels({ items: makeModels().items.map((item) => (item.kind === 'chat' ? { ...item, installed: true } : item)) });
    const { user, api } = await openDialog({ api: { models } });

    await user.selectOptions(modelSelect(), 'exaone-3.5-7.8b');
    expect(modelSelect().value).toBe('exaone-3.5-7.8b');
    await user.click(startButton());

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    expect(creates(api)[0]).toMatchObject({ modelProfileId: 'exaone-3.5-7.8b' });
  });

  it('/api/models 조회가 실패하면 "기본 모델" 하나만 비활성으로 보이고, modelProfileId를 빼고 시작한다', async () => {
    const { user, api, character } = await openDialog({
      api: { interceptApi: (request) => (request.path === '/api/models' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) },
    });

    expect(optionLabels(modelSelect())).toEqual(['기본 모델']);
    // 실패 상태에서도 단일 선택지 선택 상자는 비활성이다 (고를 수 있는 것이 없다)
    expect(modelSelect().disabled).toBe(true);
    expect(modelSelect().getAttribute('aria-busy')).toBe('false');
    // 실패 안내가 보이고 선택 상자에 aria-describedby로 연결된다
    const failedNote = within(dialogElement()).getByText('모델 목록을 불러오지 못했습니다.');
    expect(modelSelect().getAttribute('aria-describedby')).toBe(failedNote.id);
    expect(startButton().getAttribute('aria-disabled')).toBeNull();
    // 실패는 재시도하지 않는다 (시작을 기다리게 하지 않는다)
    expect(api.calls().filter((call) => call === 'GET /api/models')).toHaveLength(1);

    await user.click(startButton());

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    const body = creates(api)[0];
    expect(body).toEqual({ characterId: character.id, characterVersionNo: 1, personaId: null, greetingIndex: 0 });
    expect(body !== null && typeof body === 'object' && 'modelProfileId' in body).toBe(false);
  });

  it('모델 목록을 불러오는 동안 시작 버튼은 aria-disabled이고 눌러도 요청하지 않으며, 끝나면 시작할 수 있다', async () => {
    const pending = deferred<Response>();
    const { user, api } = await openDialog({
      api: { interceptApi: (request) => (request.path === '/api/models' ? pending.promise : undefined) },
      skipReady: true,
    });

    expect(startButton().getAttribute('aria-disabled')).toBe('true');
    expect(modelSelect().getAttribute('aria-busy')).toBe('true');
    expect(optionLabels(modelSelect())).toEqual(['불러오는 중…']);
    // 불러오는 동안에도 단일 선택지 선택 상자는 비활성이고, 실패 안내는 없다
    expect(modelSelect().disabled).toBe(true);
    expect(within(dialogElement()).queryByText('모델 목록을 불러오지 못했습니다.')).toBeNull();
    await user.click(startButton());
    expect(creates(api)).toEqual([]);

    pending.resolve(jsonResponse(makeModels()));
    await waitUntilReady();
    // 불러온 뒤에는 활성 선택 상자로 바뀐다
    expect(modelSelect().disabled).toBe(false);
    expect(optionLabels(modelSelect())).toEqual(['qwen3-8b (기본)', 'exaone-3.5-7.8b (미설치)']);
  });
});

describe('첫 인사 선택 (AC22)', () => {
  it('첫 인사와 대체 인사를 라디오로 보이고 첫 인사가 선택되어 있으며, 치환된 미리보기를 보여준다 (페르소나 없음 → 사용자)', async () => {
    await openDialog({ character: GREETING_CHARACTER });

    const group = within(dialogElement()).getByRole('group', { name: '첫 인사' });
    expect(within(group).getByRole('radio', { name: '첫 인사' })).toHaveProperty('checked', true);
    expect(within(group).getByRole('radio', { name: '대체 인사 1' })).toHaveProperty('checked', false);
    expect(within(group).getByRole('radio', { name: '대체 인사 2' })).toHaveProperty('checked', false);
    expect(within(group).getByText('안녕 사용자, 나는 다이얼로그 캐릭터야.')).toBeTruthy();
    expect(within(group).getByText('대체 하나 사용자')).toBeTruthy();
    expect(within(group).getByText('대체 둘 다이얼로그 캐릭터')).toBeTruthy();
  });

  it('페르소나를 바꾸면 미리보기의 {{user}}가 그 이름으로 바뀐다', async () => {
    const persona = makePersona({ name: '여름' });
    const { user } = await openDialog({ character: GREETING_CHARACTER, api: { personas: [persona] } });

    await user.selectOptions(personaSelect(), persona.id);

    const group = within(dialogElement()).getByRole('group', { name: '첫 인사' });
    expect(within(group).getByText('안녕 여름, 나는 다이얼로그 캐릭터야.')).toBeTruthy();
    expect(within(group).getByText('대체 하나 여름')).toBeTruthy();
  });

  it('페르소나가 없을 때 {{user}}는 캐릭터 언어가 ko면 "사용자", en이면 "User"이다', async () => {
    await openDialog({ character: { currentVersion: { lang: 'en', greeting: 'Hello {{user}}' } } });

    expect(within(dialogElement()).getByText('Hello User')).toBeTruthy();
  });

  it('대체 인사를 고르면 greetingIndex가 그 번호(대체 인사 N = N)로 전송된다', async () => {
    const { user, api } = await openDialog({ character: GREETING_CHARACTER });

    await user.click(within(dialogElement()).getByRole('radio', { name: '대체 인사 2' }));
    expect(within(dialogElement()).getByRole('radio', { name: '대체 인사 2' })).toHaveProperty('checked', true);
    expect(within(dialogElement()).getByRole('radio', { name: '첫 인사' })).toHaveProperty('checked', false);
    await user.click(startButton());

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    expect(creates(api)[0]).toMatchObject({ greetingIndex: 2 });
  });

  it('미리보기가 100자를 넘으면 앞 100자 + "…"으로 줄이고, "전체 보기"/"접기"가 aria-expanded로 펼친다', async () => {
    const long = '가'.repeat(150);
    const { user } = await openDialog({ character: { currentVersion: { greeting: long } } });
    const group = within(dialogElement()).getByRole('group', { name: '첫 인사' });
    const toggle = asButton(within(group).getByRole('button', { name: '전체 보기' }));
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(group).getByText(`${'가'.repeat(100)}…`)).toBeTruthy();
    expect(within(group).queryByText(long)).toBeNull();

    await user.click(toggle);

    expect(within(group).getByText(long)).toBeTruthy();
    const collapse = asButton(within(group).getByRole('button', { name: '접기' }));
    expect(collapse.getAttribute('aria-expanded')).toBe('true');
    expect(collapse.getAttribute('aria-controls')).toBe(within(group).getByText(long).id);

    await user.click(collapse);

    expect(within(group).getByText(`${'가'.repeat(100)}…`)).toBeTruthy();
    expect(within(group).getByRole('button', { name: '전체 보기' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('치환한 뒤 길이로 줄임을 판단한다: 정확히 100자인 인사는 줄이지 않고 "전체 보기"도 없다', async () => {
    const exact = '나'.repeat(100);
    await openDialog({ character: { currentVersion: { greeting: exact } } });

    expect(within(dialogElement()).getByText(exact)).toBeTruthy();
    expect(within(dialogElement()).queryByRole('button', { name: '전체 보기' })).toBeNull();
  });

  it('첫 인사가 비어 있고 대체 인사가 있으면 첫 인사 항목에 "첫 인사가 없습니다."를 보인다', async () => {
    await openDialog({ character: { currentVersion: { greeting: '  ', alternateGreetings: ['대체만 있음'] } } });

    const group = within(dialogElement()).getByRole('group', { name: '첫 인사' });
    expect(within(group).getByText('첫 인사가 없습니다.')).toBeTruthy();
    expect(within(group).getByText('대체만 있음')).toBeTruthy();
  });

  it('첫 인사도 대체 인사도 없으면 선택 영역 대신 안내를 보이고 greetingIndex 0으로 시작한다', async () => {
    const { user, api } = await openDialog();

    expect(within(dialogElement()).queryByRole('group', { name: '첫 인사' })).toBeNull();
    expect(within(dialogElement()).queryByRole('radio')).toBeNull();
    expect(within(dialogElement()).getByText('이 캐릭터에는 첫 인사가 없습니다.')).toBeTruthy();

    await user.click(startButton());

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    expect(creates(api)[0]).toMatchObject({ greetingIndex: 0 });
  });

  it('인사 본문은 HTML이 아니라 텍스트로만 그린다', async () => {
    const { container } = await openDialog({ character: { currentVersion: { greeting: '<b>굵게</b> <img src="x" onerror="alert(1)">' } } });

    expect(within(dialogElement()).getByText('<b>굵게</b> <img src="x" onerror="alert(1)">')).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('시작 (AC23)', () => {
  it('성공하면 대화 화면으로 이동하고, POST는 정확히 한 번이며 본문은 문서화된 필드뿐이다', async () => {
    const persona = makePersona({ name: '여름', isDefault: true });
    const { user, api, character, router } = await openDialog({ character: GREETING_CHARACTER, api: { personas: [persona] } });

    await user.click(startButton());

    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/sessions\/[0-9a-f-]{36}$/);
    });
    expect(creates(api)).toEqual([
      { characterId: character.id, characterVersionNo: 1, personaId: persona.id, greetingIndex: 0, modelProfileId: 'qwen3-8b' },
    ]);
    // 대화 화면: 기본 제목(캐릭터 이름 · 생성 시각)과 치환된 첫 인사
    const created = api.sessions[0];
    expect(created).toBeDefined();
    expect(router.state.location.pathname).toBe(`/sessions/${created?.id ?? ''}`);
    expect(await screen.findByText('안녕 여름, 나는 다이얼로그 캐릭터야.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('두 번 연속 누르면(user.dblClick) POST는 정확히 한 번이다', async () => {
    const pending = deferred<Response>();
    const { user, api } = await openDialog({
      api: { interceptApi: (request) => (request.method === 'POST' && request.path === '/api/sessions' ? pending.promise : undefined) },
    });

    await user.dblClick(startButton());

    expect(creates(api)).toHaveLength(1);
    pending.resolve(apiErrorResponse(500, 'INTERNAL', 'Internal server error'));
    await within(dialogElement()).findByRole('alert');
    expect(creates(api)).toHaveLength(1);
  });

  it('같은 틱에 동기적으로 두 번 제출해도 POST는 정확히 한 번이다 (ref 가드)', async () => {
    const pending = deferred<Response>();
    const { api } = await openDialog({
      api: { interceptApi: (request) => (request.method === 'POST' && request.path === '/api/sessions' ? pending.promise : undefined) },
    });
    const button = startButton();

    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
      fireEvent.click(button);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(creates(api)).toHaveLength(1);
    });
    pending.resolve(apiErrorResponse(500, 'INTERNAL', 'Internal server error'));
    await within(dialogElement()).findByRole('alert');
    expect(creates(api)).toHaveLength(1);
  });

  it('요청 중에는 시작/취소 버튼이 aria-disabled(disabled 아님)이고 시작 버튼은 aria-busy이며 포커스를 유지하고, Esc와 반복 클릭은 무시된다', async () => {
    const pending = deferred<Response>();
    const { user, api, router } = await openDialog({
      api: { interceptApi: (request) => (request.method === 'POST' && request.path === '/api/sessions' ? pending.promise : undefined) },
    });
    const dialog = dialogElement();
    const start = startButton();
    const cancel = cancelButton();

    await user.click(start);

    await waitFor(() => {
      expect(start.getAttribute('aria-disabled')).toBe('true');
    });
    expect(start.getAttribute('aria-busy')).toBe('true');
    expect(start.textContent).toBe('시작하는 중…');
    expect(start.disabled).toBe(false);
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    expect(cancel.disabled).toBe(false);
    expect(document.activeElement).toBe(start);

    await user.click(cancel);
    expect(screen.getByRole('dialog', { name: '새 대화' })).toBe(dialog);
    await user.click(start);
    expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
    expect(screen.getByRole('dialog', { name: '새 대화' })).toBe(dialog);
    expect(creates(api)).toHaveLength(1);
    expect(router.state.location.pathname).toMatch(/^\/characters\//);

    await act(async () => {
      pending.resolve(apiErrorResponse(500, 'INTERNAL', 'Internal server error'));
      await pending.promise;
    });
    // 실패하면 다시 누를 수 있다
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(startButton().getAttribute('aria-disabled')).toBeNull();
    expect(startButton().getAttribute('aria-busy')).toBe('false');
    expect(cancelButton().getAttribute('aria-disabled')).toBeNull();
  });
});

describe('오류 처리 (AC24)', () => {
  it('409(캐릭터가 다른 곳에서 수정됨): 안내를 보이고 캐릭터와 목록을 다시 불러오며, 다시 누르면 최신 버전 번호로 시작한다', async () => {
    const { user, api, character, router } = await openDialog({ character: { currentVersion: { greeting: '이전 인사' } } });
    expect(within(dialogElement()).getByText('이전 인사')).toBeTruthy();
    api.publishElsewhere(character.id, { greeting: '새 인사' });

    await user.click(startButton());

    const alert = await within(dialogElement()).findByRole('alert');
    expect(alert.textContent).toBe('캐릭터가 다른 곳에서 수정되었습니다. 최신 내용을 다시 불러왔으니 확인한 뒤 시작하세요.');
    // 대화상자는 열려 있고, 최신 버전의 첫 인사로 바뀐다
    expect(await within(dialogElement()).findByText('새 인사')).toBeTruthy();
    expect(within(dialogElement()).queryByText('이전 인사')).toBeNull();
    expect(creates(api)).toEqual([
      { characterId: character.id, characterVersionNo: 1, personaId: null, greetingIndex: 0, modelProfileId: 'qwen3-8b' },
    ]);
    // 무효화로 캐릭터 상세와 대화 목록을 다시 불러왔다
    const calls = api.calls();
    const afterPost = calls.slice(calls.indexOf(SESSIONS_POST) + 1);
    expect(afterPost).toContain(`GET /api/characters/${character.id}`);
    expect(afterPost).toContain(`GET /api/sessions?characterId=${character.id}`);
    expect(afterPost).toContain('GET /api/personas');

    await user.click(startButton());

    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/sessions\//);
    });
    expect(creates(api)).toHaveLength(2);
    expect(creates(api)[1]).toMatchObject({ characterVersionNo: 2 });
  });

  it('404 Persona not found: 페르소나 삭제 안내를 보이고 목록을 다시 불러오며 선택을 기본(없으면 "페르소나 없음")으로 되돌린다', async () => {
    const persona = makePersona({ name: '곧 삭제될 페르소나', isDefault: true });
    const { user, api, character } = await openDialog({ api: { personas: [persona] } });
    expect(selectedLabel(personaSelect())).toBe('곧 삭제될 페르소나');
    // 다른 곳에서 삭제
    api.personas.state.splice(0, 1);

    await user.click(startButton());

    const alert = await within(dialogElement()).findByRole('alert');
    expect(alert.textContent).toBe('선택한 페르소나가 삭제되었습니다. 다른 페르소나를 선택하세요.');
    await waitFor(() => {
      expect(optionLabels(personaSelect())).toEqual(['페르소나 없음']);
    });
    expect(selectedLabel(personaSelect())).toBe('페르소나 없음');
    expect(creates(api)).toHaveLength(1);
    const calls = api.calls();
    expect(calls.slice(calls.indexOf(SESSIONS_POST) + 1)).toContain('GET /api/personas');

    // 다시 누르면 personaId null로 성공한다
    await user.click(startButton());
    await waitFor(() => {
      expect(creates(api)).toHaveLength(2);
    });
    expect(creates(api)[1]).toEqual({ characterId: character.id, characterVersionNo: 1, personaId: null, greetingIndex: 0, modelProfileId: 'qwen3-8b' });
  });

  it('404 Character not found: "이 캐릭터는 삭제되었습니다." 안내를 보이고 대화상자는 열린 채 남는다', async () => {
    const { user, api } = await openDialog({
      api: {
        interceptApi: (request) =>
          request.method === 'POST' && request.path === '/api/sessions' ? apiErrorResponse(404, 'NOT_FOUND', 'Character not found') : undefined,
      },
    });

    await user.click(startButton());

    const alert = await within(dialogElement()).findByRole('alert');
    expect(alert.textContent).toBe('이 캐릭터는 삭제되었습니다.');
    expect(creates(api)).toHaveLength(1);
  });

  it('캐릭터가 실제로 삭제된 경우: 안내 뒤 상세 다시 불러오기가 404를 받아 "캐릭터를 찾을 수 없습니다" 화면이 된다', async () => {
    const { user, api, character } = await openDialog();
    api.deleteElsewhere(character.id);

    await user.click(startButton());

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터를 찾을 수 없습니다' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(creates(api)).toHaveLength(1);
  });

  it('400 modelProfileId: 모델 안내를 보이고 모델 목록을 다시 불러오며 선택을 기본으로 되돌린다', async () => {
    const models = makeModels({ items: makeModels().items.map((item) => (item.kind === 'chat' ? { ...item, installed: true } : item)) });
    const { user, api } = await openDialog({
      api: {
        models,
        interceptApi: (request) =>
          request.method === 'POST' && request.path === '/api/sessions'
            ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: 'modelProfileId', message: '대화에 사용할 수 없는 모델입니다.' }])
            : undefined,
      },
    });
    await user.selectOptions(modelSelect(), 'exaone-3.5-7.8b');
    expect(modelSelect().value).toBe('exaone-3.5-7.8b');

    await user.click(startButton());

    const alert = await within(dialogElement()).findByRole('alert');
    expect(alert.textContent).toBe('선택한 모델을 사용할 수 없습니다. 다른 모델을 선택하세요.');
    await waitFor(() => {
      expect(api.calls().filter((call) => call === 'GET /api/models')).toHaveLength(2);
    });
    expect(modelSelect().value).toBe('qwen3-8b');
    expect(creates(api)).toHaveLength(1);
  });

  it('400 greetingIndex 등 그 밖의 검증 오류는 일반 실패 안내이다', async () => {
    const { user } = await openDialog({
      api: {
        interceptApi: (request) =>
          request.method === 'POST' && request.path === '/api/sessions'
            ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: 'greetingIndex', message: '선택한 첫 인사가 이 캐릭터 버전에 없습니다.' }])
            : undefined,
      },
    });

    await user.click(startButton());

    const alert = await within(dialogElement()).findByRole('alert');
    expect(alert.textContent).toBe('대화를 시작하지 못했습니다. 잠시 후 다시 시도하세요.');
  });

  it('500과 네트워크 오류도 일반 실패 안내이고, 닫히지 않으며 다시 눌러 성공할 수 있다', async () => {
    let failure: 'server' | 'network' | 'none' = 'server';
    const { user, api, router } = await openDialog({
      api: {
        interceptApi: (request) => {
          if (request.method !== 'POST' || request.path !== '/api/sessions') {
            return undefined;
          }
          if (failure === 'server') {
            return apiErrorResponse(500, 'INTERNAL', 'Internal server error');
          }
          return failure === 'network' ? Promise.reject(new TypeError('Failed to fetch')) : undefined;
        },
      },
    });

    await user.click(startButton());
    expect((await within(dialogElement()).findByRole('alert')).textContent).toBe('대화를 시작하지 못했습니다. 잠시 후 다시 시도하세요.');

    failure = 'network';
    await user.click(startButton());
    await waitFor(() => {
      expect(creates(api)).toHaveLength(2);
    });
    expect((await within(dialogElement()).findByRole('alert')).textContent).toBe('대화를 시작하지 못했습니다. 잠시 후 다시 시도하세요.');

    failure = 'none';
    await user.click(startButton());
    await waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/sessions\//);
    });
    expect(creates(api)).toHaveLength(3);
  });

  it('다시 누르면 이전 오류 안내가 사라진다', async () => {
    const pending = deferred<Response>();
    let calls = 0;
    const { user } = await openDialog({
      api: {
        interceptApi: (request) => {
          if (request.method !== 'POST' || request.path !== '/api/sessions') {
            return undefined;
          }
          calls += 1;
          return calls === 1 ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : pending.promise;
        },
      },
    });
    await user.click(startButton());
    await within(dialogElement()).findByRole('alert');

    await user.click(startButton());

    await waitFor(() => {
      expect(within(dialogElement()).queryByRole('alert')).toBeNull();
    });
    expect(startButton().getAttribute('aria-busy')).toBe('true');
  });
});
