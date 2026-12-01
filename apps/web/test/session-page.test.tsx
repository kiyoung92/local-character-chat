import { ModelProfileIdSchema, PersonaIdSchema, SessionTitleSchema, UpdateSessionRequestSchema } from '@lcc/shared';
import type { Session, SessionMessage } from '@lcc/shared';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { fetchSessions, sessionListQueryKey, sessionQueryKey, useUpdateSession } from '../src/api/sessions';

import {
  apiErrorResponse,
  asButton,
  deferred,
  jsonResponse,
  makeModels,
  makeModelsOllamaDown,
  makeSession,
  makeSessionMessage,
  renderAppAt,
  stubAppApi,
} from './support';
import type { AppApiOptions, Deferred, SessionOverrides } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 대화 화면 (AC25, AC26, AC27, AC31): 제목 인라인 수정, 캐릭터/페르소나/모델 헤더, 첫 인사 말풍선(텍스트만, 줄바꿈, 표시 시점 치환),
// 삭제 흐름, 찾을 수 없음/불러오기 실패

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

const koFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
const CREATED_AT = '2026-03-04T05:06:07.000Z';
const DEFAULT_TITLE = `세션 캐릭터 · ${koFormat.format(new Date(CREATED_AT))}`;
const TITLE_SAVE_FAILED = '제목을 저장하지 못했습니다. 잠시 후 다시 시도하세요.';
const MODEL_CHANGE_FAILED = '모델을 바꾸지 못했습니다. 잠시 후 다시 시도하세요.';

function asSelect(element: HTMLElement): HTMLSelectElement {
  if (!(element instanceof HTMLSelectElement)) {
    throw new Error('element is not a select');
  }
  return element;
}

function asInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error('element is not an input');
  }
  return element;
}

function allInstalledModels() {
  return makeModels({ items: makeModels().items.map((item) => (item.kind === 'chat' ? { ...item, installed: true } : item)) });
}

interface OpenSessionOptions {
  readonly session?: SessionOverrides;
  readonly messages?: readonly SessionMessage[];
  readonly api?: AppApiOptions;
}

async function openSession({ session: sessionOverrides = {}, messages = [], api: apiOptions = {} }: OpenSessionOptions = {}) {
  const user = userEvent.setup();
  const session = makeSession({
    title: '나의 대화',
    createdAt: CREATED_AT,
    ...sessionOverrides,
    character: { name: '세션 캐릭터', ...sessionOverrides.character },
  });
  const api = stubAppApi([], { sessions: [session], messages: { [session.id]: messages }, ...apiOptions });
  const rendered = await renderAppAt(`/sessions/${session.id}`);
  const title = sessionOverrides.title ?? '나의 대화';
  await screen.findByRole('heading', { level: 2, name: title === '' ? DEFAULT_TITLE : title });
  return { user, api, session, ...rendered };
}

function modelSelect(): HTMLSelectElement {
  return asSelect(screen.getByRole('combobox', { name: '모델' }));
}

async function readyModelSelect(): Promise<HTMLSelectElement> {
  const select = await screen.findByRole('combobox', { name: '모델' });
  await waitFor(() => {
    expect(asSelect(select).disabled).toBe(false);
  });
  return asSelect(select);
}

// 대화 화면에는 polite 영역이 둘이다: 헤더의 모델 변경 안내와 채팅 영역의 응답 완료 안내(sr-only, I6b).
// 이 파일의 모델 안내 검사는 헤더 쪽을 가리킨다.
function modelStatus(): HTMLElement {
  const regions = screen.getAllByRole('status').filter((element) => !element.classList.contains('sr-only'));
  expect(regions).toHaveLength(1);
  const [region] = regions;
  if (region === undefined) {
    throw new Error('model status region not found');
  }
  return region;
}

function sessionRequests(api: ReturnType<typeof stubAppApi>, method: string): readonly string[] {
  return api.calls().filter((call) => call.startsWith(`${method} /api/sessions/`));
}

describe('헤더 (AC25)', () => {
  it('제목(h2), 캐릭터 이름 링크, 페르소나 이름, 모델 선택, 삭제 버튼을 보여주고 메시지 입력창이 전송 불가 안내를 대체한다 (AC22)', async () => {
    const personaId = PersonaIdSchema.parse(globalThis.crypto.randomUUID());
    const { session } = await openSession({ session: { persona: { id: personaId, name: '예시 페르소나' } } });

    const heading = screen.getByRole('heading', { level: 2, name: '나의 대화' });
    expect(heading.id).toBe('session-title');
    expect(heading.getAttribute('tabindex')).toBe('-1');
    expect(screen.getByRole('region', { name: '나의 대화' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '세션 캐릭터' }).getAttribute('href')).toBe(`/characters/${session.character.id}`);
    expect(screen.getByText('예시 페르소나')).toBeTruthy();
    expect(screen.queryByText('페르소나 없음')).toBeNull();
    expect(screen.getByRole('button', { name: '대화 삭제' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '제목 수정' })).toBeTruthy();
    // I6b: "메시지 전송은 아직 지원되지 않습니다" 안내는 없고 입력창(composer)과 보내기 버튼이 있다
    expect(screen.queryByText('메시지 전송은 아직 지원되지 않습니다')).toBeNull();
    expect(await screen.findByRole('textbox', { name: '메시지' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '보내기' })).toBeTruthy();
  });

  it('페르소나가 없으면 "페르소나 없음"을 보여준다 (삭제된 페르소나도 같다)', async () => {
    await openSession({ session: { persona: null } });

    expect(screen.getByText('페르소나 없음')).toBeTruthy();
  });

  it('저장된 제목이 비어 있으면 "<캐릭터 이름> · <생성 시각>" 기본 제목을 보여준다', async () => {
    await openSession({ session: { title: '' } });

    expect(screen.getByRole('heading', { level: 2, name: DEFAULT_TITLE })).toBeTruthy();
  });

  it('제목과 캐릭터/페르소나 이름은 HTML이 아니라 텍스트로만 그린다', async () => {
    const personaId = PersonaIdSchema.parse(globalThis.crypto.randomUUID());
    const { container } = await openSession({
      session: {
        title: '<b>굵은</b> 제목',
        character: { name: '<i>기울임</i> 캐릭터' },
        persona: { id: personaId, name: '<u>밑줄</u> 페르소나' },
      },
    });

    expect(screen.getByRole('heading', { level: 2, name: '<b>굵은</b> 제목' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '<i>기울임</i> 캐릭터' })).toBeTruthy();
    expect(screen.getByText('<u>밑줄</u> 페르소나')).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('i')).toBeNull();
    expect(container.querySelector('u')).toBeNull();
  });

  it('GET 대화, 메시지, 모델만 요청한다 (한 번씩)', async () => {
    const { api, session } = await openSession();
    await screen.findByText('아직 메시지가 없습니다.');
    await readyModelSelect();

    expect([...api.calls()].sort()).toEqual([`GET /api/sessions/${session.id}`, `GET /api/sessions/${session.id}/messages`, 'GET /api/models'].sort());
  });
});

describe('제목 수정 (AC25)', () => {
  it('"제목 수정"을 누르면 현재 제목이 채워진 입력에 포커스하고, Enter로 저장하면 PATCH 한 번 후 새 제목과 "제목 수정" 포커스로 돌아간다', async () => {
    const { user, api, session } = await openSession();

    await user.click(screen.getByRole('button', { name: '제목 수정' }));

    const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
    expect(input.value).toBe('나의 대화');
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole('button', { name: '저장' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '취소' })).toBeTruthy();
    // 편집 중에도 섹션 이름은 유지된다
    expect(screen.getByRole('region', { name: '나의 대화' })).toBeTruthy();

    await user.clear(input);
    await user.type(input, '  새 제목  {Enter}');

    expect(await screen.findByRole('heading', { level: 2, name: '새 제목' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: '대화 제목' })).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '제목 수정' }));
    });
    expect(api.mutations().map((request) => `${request.method} ${request.path}`)).toEqual([`PATCH /api/sessions/${session.id}`]);
    // 앞뒤 공백은 서버 규칙(trim)에 맞춰 잘려서 전송된다
    expect(api.mutations()[0]?.body).toEqual({ title: '새 제목' });
  });

  it('"저장" 버튼으로도 저장되고, 제목이 바뀌면 상세 캐시에 반영된다 (추가 GET 없이)', async () => {
    const { user, api, session } = await openSession();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
    await user.clear(input);
    await user.type(input, '버튼으로 저장');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByRole('heading', { level: 2, name: '버튼으로 저장' })).toBeTruthy();
    expect(api.mutations()).toHaveLength(1);
    expect(sessionRequests(api, 'GET').filter((call) => call === `GET /api/sessions/${session.id}`)).toHaveLength(1);
  });

  it('Esc는 요청 없이 편집을 취소하고 원래 제목과 "제목 수정" 포커스로 돌아간다', async () => {
    const { user, api } = await openSession();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
    await user.clear(input);
    await user.type(input, '버릴 제목');

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('textbox', { name: '대화 제목' })).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: '나의 대화' })).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '제목 수정' }));
    });
    expect(api.mutations()).toEqual([]);
  });

  it('"취소" 버튼도 요청 없이 편집을 취소하고, 다시 열면 저장된 제목으로 시작한다', async () => {
    const { user, api } = await openSession();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    await user.type(screen.getByRole('textbox', { name: '대화 제목' }), '추가 입력');

    await user.click(screen.getByRole('button', { name: '취소' }));

    expect(screen.queryByRole('textbox', { name: '대화 제목' })).toBeNull();
    expect(api.mutations()).toEqual([]);
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    expect(asInput(screen.getByRole('textbox', { name: '대화 제목' })).value).toBe('나의 대화');
  });

  it('바뀐 것이 없으면(공백만 다른 경우 포함) 요청 없이 편집을 닫는다', async () => {
    const { user, api } = await openSession();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    await user.keyboard('{Enter}');

    expect(screen.queryByRole('textbox', { name: '대화 제목' })).toBeNull();
    expect(api.mutations()).toEqual([]);

    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
    await user.type(input, '   {Enter}');

    expect(screen.queryByRole('textbox', { name: '대화 제목' })).toBeNull();
    expect(api.mutations()).toEqual([]);
  });

  it('기본 제목 상태(저장된 제목이 빈 문자열): 입력은 비어 있고 기본 제목이 자리표시자이며, 아무것도 안 바꾸면 요청하지 않는다', async () => {
    const { user, api } = await openSession({ session: { title: '' } });

    await user.click(screen.getByRole('button', { name: '제목 수정' }));

    const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
    expect(input.value).toBe('');
    expect(input.placeholder).toBe(DEFAULT_TITLE);
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('textbox', { name: '대화 제목' })).toBeNull();
    expect(api.mutations()).toEqual([]);
  });

  it('제목을 비우고 저장하면 title ""을 보내고 기본 제목으로 돌아간다', async () => {
    const { user, api } = await openSession();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    await user.clear(screen.getByRole('textbox', { name: '대화 제목' }));

    await user.keyboard('{Enter}');

    expect(await screen.findByRole('heading', { level: 2, name: DEFAULT_TITLE })).toBeTruthy();
    expect(api.mutations()).toHaveLength(1);
    expect(api.mutations()[0]?.body).toEqual({ title: '' });
  });

  it('공백만 입력하고 저장해도 title ""(기본 제목)으로 저장된다', async () => {
    const { user, api } = await openSession();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = screen.getByRole('textbox', { name: '대화 제목' });
    await user.clear(input);
    await user.type(input, '   ');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByRole('heading', { level: 2, name: DEFAULT_TITLE })).toBeTruthy();
    expect(api.mutations()[0]?.body).toEqual({ title: '' });
  });

  it('80자를 넘으면 입력 아래에 role=alert 오류와 aria-invalid, 입력 포커스를 두고 요청하지 않으며, 고치면 오류가 사라진다', async () => {
    const { user, api } = await openSession();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
    fireEvent.change(input, { target: { value: '가'.repeat(81) } });

    await user.click(screen.getByRole('button', { name: '저장' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('제목은 80자 이하로 입력하세요.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(document.activeElement).toBe(input);
    expect(api.mutations()).toEqual([]);

    await user.clear(input);
    await user.type(input, '고친 제목');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.getAttribute('aria-invalid')).toBeNull();

    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 2, name: '고친 제목' })).toBeTruthy();
  });

  it('정확히 80자는 저장된다 (경계)', async () => {
    const { user, api } = await openSession();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = screen.getByRole('textbox', { name: '대화 제목' });
    fireEvent.change(input, { target: { value: '나'.repeat(80) } });

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByRole('heading', { level: 2, name: '나'.repeat(80) })).toBeTruthy();
    expect(api.mutations()).toHaveLength(1);
  });

  it('저장할 수 없는 문자(NUL)가 있으면 공유 스키마의 오류를 보이고 요청하지 않는다', async () => {
    const { user, api } = await openSession();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = screen.getByRole('textbox', { name: '대화 제목' });
    const value = 'a\u0000b';
    fireEvent.change(input, { target: { value } });
    const parsed = SessionTitleSchema.safeParse(value);
    const expected = parsed.success ? undefined : parsed.error.issues[0]?.message;
    expect(expected).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect((await screen.findByRole('alert')).textContent).toBe(expected);
    expect(api.mutations()).toEqual([]);
  });

  it('저장 중에는 "저장 중…" aria-disabled + aria-busy이고, 반복 Enter/클릭과 Esc는 무시되어 PATCH는 한 번이다', async () => {
    const pending = deferred<Response>();
    const { user, api, session } = await openSession({
      api: { interceptApi: (request) => (request.method === 'PATCH' ? pending.promise : undefined) },
    });
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
    await user.clear(input);
    await user.type(input, '느린 저장');

    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');

    const saving = asButton(await screen.findByRole('button', { name: '저장 중…' }));
    expect(saving.getAttribute('aria-disabled')).toBe('true');
    expect(saving.getAttribute('aria-busy')).toBe('true');
    expect(saving.disabled).toBe(false);
    const cancel = asButton(screen.getByRole('button', { name: '취소' }));
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    await user.click(saving);
    await user.click(cancel);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('textbox', { name: '대화 제목' })).toBeTruthy();
    expect(api.mutations()).toHaveLength(1);

    await act(async () => {
      pending.resolve(jsonResponse({ ...session, title: '느린 저장' }));
      await pending.promise;
    });
    expect(await screen.findByRole('heading', { level: 2, name: '느린 저장' })).toBeTruthy();
    expect(api.mutations()).toHaveLength(1);
  });

  it('서버 오류이면 편집을 유지한 채 저장 실패 안내를 입력 아래에 보이고 포커스를 입력에 둔다. 다시 눌러 성공할 수 있다', async () => {
    let failing = true;
    const { user, api } = await openSession({
      api: { interceptApi: (request) => (failing && request.method === 'PATCH' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) },
    });
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
    await user.clear(input);
    await user.type(input, '재시도 제목');

    await user.keyboard('{Enter}');

    expect((await screen.findByRole('alert')).textContent).toBe(TITLE_SAVE_FAILED);
    expect(screen.getByRole('textbox', { name: '대화 제목' })).toBe(input);
    expect(input.value).toBe('재시도 제목');
    expect(document.activeElement).toBe(input);
    expect(asButton(screen.getByRole('button', { name: '저장' })).getAttribute('aria-disabled')).toBeNull();

    failing = false;
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('heading', { level: 2, name: '재시도 제목' })).toBeTruthy();
    expect(api.mutations()).toHaveLength(2);
  });

  it('서버가 title 검증 오류(400)를 주면 그 메시지를 입력 아래에 보인다', async () => {
    const { user } = await openSession({
      api: {
        interceptApi: (request) =>
          request.method === 'PATCH'
            ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: 'title', message: '제목은 80자 이하로 입력하세요.' }])
            : undefined,
      },
    });
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    await user.type(screen.getByRole('textbox', { name: '대화 제목' }), '추가');

    await user.keyboard('{Enter}');

    expect((await screen.findByRole('alert')).textContent).toBe('제목은 80자 이하로 입력하세요.');
  });

  it('다른 곳에서 이미 삭제된 대화(404)이면 홈으로 이동해 "이미 삭제된 대화입니다."를 알린다', async () => {
    const { user, api, session, router } = await openSession();
    api.deleteSessionElsewhere(session.id);
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    await user.type(screen.getByRole('textbox', { name: '대화 제목' }), '추가');

    await user.keyboard('{Enter}');

    expect(await screen.findByText('이미 삭제된 대화입니다.')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
  });
});

describe('모델 선택 (AC25)', () => {
  it('chat 용도 프로필만 보여주고, 현재 모델이 선택되어 있으며 미설치는 비활성 "(미설치)"이고 pull 안내가 연결된다', async () => {
    await openSession();

    const select = await readyModelSelect();
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['qwen3-8b (기본)', 'exaone-3.5-7.8b (미설치)']);
    expect(select.value).toBe('qwen3-8b');
    expect(select.options[1]?.disabled).toBe(true);
    const hint = screen.getByText('미설치 모델은 터미널에서 ollama pull <모델>로 설치할 수 있습니다.');
    expect(select.getAttribute('aria-describedby')).toContain(hint.id);
  });

  it('바꾸면 PATCH 한 번으로 저장하고 polite 영역에 "다음 응답부터 <모델>을 사용합니다"를 알린다', async () => {
    const { user, api, session } = await openSession({ api: { models: allInstalledModels() } });
    const select = await readyModelSelect();
    const status = modelStatus();
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toBe('');

    await user.selectOptions(select, 'exaone-3.5-7.8b');

    await waitFor(() => {
      expect(status.textContent).toBe('다음 응답부터 exaone-3.5-7.8b을 사용합니다');
    });
    expect(select.value).toBe('exaone-3.5-7.8b');
    expect(api.mutations().map((request) => `${request.method} ${request.path}`)).toEqual([`PATCH /api/sessions/${session.id}`]);
    expect(api.mutations()[0]?.body).toEqual({ modelProfileId: 'exaone-3.5-7.8b' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('저장 중에는 새 값을 먼저 보여주고(aria-busy), 저장 중의 다른 변경은 무시한다', async () => {
    const pending = deferred<Response>();
    const { user, api, session } = await openSession({
      api: { models: allInstalledModels(), interceptApi: (request) => (request.method === 'PATCH' ? pending.promise : undefined) },
    });
    const select = await readyModelSelect();

    await user.selectOptions(select, 'exaone-3.5-7.8b');

    expect(select.value).toBe('exaone-3.5-7.8b');
    expect(select.getAttribute('aria-busy')).toBe('true');
    expect(modelStatus().textContent).toBe('');
    await user.selectOptions(select, 'qwen3-8b');
    expect(api.mutations()).toHaveLength(1);

    await act(async () => {
      pending.resolve(jsonResponse({ ...session, modelProfileId: 'exaone-3.5-7.8b' }));
      await pending.promise;
    });
    await waitFor(() => {
      expect(modelStatus().textContent).toBe('다음 응답부터 exaone-3.5-7.8b을 사용합니다');
    });
    expect(select.value).toBe('exaone-3.5-7.8b');
    expect(select.getAttribute('aria-busy')).toBe('false');
  });

  it('저장이 실패하면 이전 모델로 되돌리고 role=alert 안내를 보이며 상태 알림은 비어 있다', async () => {
    const { user } = await openSession({
      api: {
        models: allInstalledModels(),
        interceptApi: (request) => (request.method === 'PATCH' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
      },
    });
    const select = await readyModelSelect();

    await user.selectOptions(select, 'exaone-3.5-7.8b');

    expect((await screen.findByRole('alert')).textContent).toBe(MODEL_CHANGE_FAILED);
    expect(select.value).toBe('qwen3-8b');
    expect(modelStatus().textContent).toBe('');
  });

  it('400 modelProfileId이면 이전 모델로 되돌리고 모델 목록을 다시 불러온다', async () => {
    const { user, api } = await openSession({
      api: {
        models: allInstalledModels(),
        interceptApi: (request) =>
          request.method === 'PATCH'
            ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: 'modelProfileId', message: '대화에 사용할 수 없는 모델입니다.' }])
            : undefined,
      },
    });
    const select = await readyModelSelect();

    await user.selectOptions(select, 'exaone-3.5-7.8b');

    expect((await screen.findByRole('alert')).textContent).toBe(MODEL_CHANGE_FAILED);
    expect(select.value).toBe('qwen3-8b');
    await waitFor(() => {
      expect(api.calls().filter((call) => call === 'GET /api/models')).toHaveLength(2);
    });
  });

  it('다른 곳에서 이미 삭제된 대화(404)이면 홈으로 이동해 "이미 삭제된 대화입니다."를 알린다', async () => {
    const { user, api, session, router } = await openSession({ api: { models: allInstalledModels() } });
    const select = await readyModelSelect();
    api.deleteSessionElsewhere(session.id);

    await user.selectOptions(select, 'exaone-3.5-7.8b');

    expect(await screen.findByText('이미 삭제된 대화입니다.')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
  });

  it('목록에 없는 모델(레지스트리에서 제거됨)은 선택된 "알 수 없는 모델 (<id>)" 비활성 선택지로 보이고, 다른 모델은 고를 수 있다', async () => {
    const { user, api, session } = await openSession({
      session: { modelProfileId: ModelProfileIdSchema.parse('retired-model') },
      api: { models: allInstalledModels() },
    });
    const select = await readyModelSelect();

    expect(select.value).toBe('retired-model');
    expect(select.selectedOptions[0]?.textContent).toBe('알 수 없는 모델 (retired-model)');
    expect(select.selectedOptions[0]?.disabled).toBe(true);
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      '알 수 없는 모델 (retired-model)',
      'qwen3-8b (기본)',
      'exaone-3.5-7.8b',
    ]);

    await user.selectOptions(select, 'qwen3-8b');

    await waitFor(() => {
      expect(modelStatus().textContent).toBe('다음 응답부터 qwen3-8b을 사용합니다');
    });
    expect(api.mutations()[0]?.body).toEqual({ modelProfileId: 'qwen3-8b' });
    expect(api.sessions.find((item) => item.id === session.id)?.modelProfileId).toBe('qwen3-8b');
    expect(screen.queryByRole('option', { name: /알 수 없는 모델/ })).toBeNull();
  });

  it('summarize 전용이나 embed 프로필로는 바꿀 수 없다 (선택지에 없다)', async () => {
    await openSession();

    const select = await readyModelSelect();
    const labels = Array.from(select.options).map((option) => option.textContent);
    expect(labels.some((label) => label.includes('summary-only'))).toBe(false);
    expect(labels.some((label) => label.includes('bge-m3'))).toBe(false);
  });

  it('Ollama에 연결할 수 없으면 경고를 보이고 모든 chat 모델이 선택 가능하다', async () => {
    await openSession({ api: { models: makeModelsOllamaDown() } });

    const select = await readyModelSelect();
    const warning = screen.getByText('Ollama에 연결할 수 없어 설치 여부를 확인하지 못했습니다');
    expect(select.getAttribute('aria-describedby')).toContain(warning.id);
    expect(Array.from(select.options).every((option) => !option.disabled)).toBe(true);
    expect(screen.queryByText(/ollama pull/)).toBeNull();
  });

  it('모델 목록을 불러오지 못하면 안내를 보이고, 선택 상자는 현재 모델만 담은 비활성 상태이다', async () => {
    await openSession({
      api: { interceptApi: (request) => (request.path === '/api/models' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) },
    });

    const note = await screen.findByText('모델 목록을 불러오지 못했습니다.');
    const select = modelSelect();
    expect(select.disabled).toBe(true);
    // 비활성 선택 상자는 실패 안내 문단과 aria-describedby로 연결된다
    expect(note.id).not.toBe('');
    expect(select.getAttribute('aria-describedby')).toBe(note.id);
    expect(select.value).toBe('qwen3-8b');
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['qwen3-8b']);
  });
});

describe('메시지 (AC26, AC31)', () => {
  it('첫 인사 말풍선은 assistant 이름(현재 캐릭터 이름)과 본문을 보이고, {{char}}/{{user}}를 대소문자 구분 없이 현재 이름으로 치환한다', async () => {
    const personaId = PersonaIdSchema.parse(globalThis.crypto.randomUUID());
    await openSession({
      session: { persona: { id: personaId, name: '여름' } },
      messages: [makeSessionMessage({ content: '안녕 {{USER}}, 나는 {{Char}}야. {{user}}!' })],
    });

    const list = await screen.findByRole('list', { name: '메시지 목록' });
    const item = within(list).getByRole('listitem');
    expect(within(item).getByText('세션 캐릭터')).toBeTruthy();
    expect(within(item).getByText('안녕 여름, 나는 세션 캐릭터야. 여름!')).toBeTruthy();
    expect(within(list).queryByText(/\{\{/)).toBeNull();
  });

  it('치환은 저장된 이름이 아니라 현재 캐릭터 이름을 쓴다 (이름이 바뀌어도 원문은 그대로)', async () => {
    await openSession({
      session: { character: { name: '바뀐 이름' } },
      messages: [makeSessionMessage({ content: '{{char}}입니다' })],
    });

    expect(await screen.findByText('바뀐 이름입니다')).toBeTruthy();
  });

  it('페르소나가 없을 때 {{user}}는 고정 버전 언어가 ko면 "사용자", en이면 "User"이다 (삭제된 페르소나 포함)', async () => {
    const { unmount } = await openSession({
      session: { persona: null, characterVersion: { lang: 'ko' } },
      messages: [makeSessionMessage({ content: '{{user}}님 환영합니다' })],
    });
    expect(await screen.findByText('사용자님 환영합니다')).toBeTruthy();
    unmount();

    await openSession({
      session: { persona: null, characterVersion: { lang: 'en' } },
      messages: [makeSessionMessage({ content: 'Welcome {{user}}' })],
    });
    expect(await screen.findByText('Welcome User')).toBeTruthy();
  });

  it('사용자 메시지의 화자 이름은 페르소나 이름(없으면 대체 이름)이다', async () => {
    const parent = makeSessionMessage({ content: '첫 인사' });
    await openSession({
      session: { persona: null, characterVersion: { lang: 'ko' } },
      messages: [parent, makeSessionMessage({ role: 'user', parentId: parent.id, content: '나의 말' })],
    });

    const list = await screen.findByRole('list', { name: '메시지 목록' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0] ?? document.body).getByText('세션 캐릭터')).toBeTruthy();
    expect(within(items[1] ?? document.body).getByText('사용자')).toBeTruthy();
    expect(within(items[1] ?? document.body).getByText('나의 말')).toBeTruthy();
  });

  it('본문은 HTML이 아니라 텍스트로만 그린다 (<b>는 글자 그대로)', async () => {
    const { container } = await openSession({
      messages: [makeSessionMessage({ content: '<b>굵게</b> <script>alert(1)</script> <img src="x" onerror="alert(1)">' })],
    });

    expect(await screen.findByText('<b>굵게</b> <script>alert(1)</script> <img src="x" onerror="alert(1)">')).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('치환된 이름의 HTML도 텍스트로만 그린다 (페르소나 이름에 태그)', async () => {
    const personaId = PersonaIdSchema.parse(globalThis.crypto.randomUUID());
    const { container } = await openSession({
      session: { persona: { id: personaId, name: '<b>이름</b>' } },
      messages: [makeSessionMessage({ content: '안녕 {{user}}' })],
    });

    expect(await screen.findByText('안녕 <b>이름</b>')).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
  });

  it('줄바꿈을 유지한다 (whitespace-pre-wrap, 본문 텍스트에 \\n 보존)', async () => {
    await openSession({ messages: [makeSessionMessage({ content: '첫째 줄\n\n셋째 줄' })] });

    const body = await screen.findByText(/첫째 줄/);
    expect(body.textContent).toBe('첫째 줄\n\n셋째 줄');
    expect(body.className).toContain('whitespace-pre-wrap');
  });

  it('메시지가 없으면 "아직 메시지가 없습니다."를 보인다 (목록 없음)', async () => {
    await openSession({ messages: [] });

    expect(await screen.findByText('아직 메시지가 없습니다.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: '메시지 목록' })).toBeNull();
  });

  it('메시지를 불러오는 동안 "불러오는 중…"을 보이고 끝나면 목록으로 바뀐다', async () => {
    const pending = deferred<Response>();
    await openSession({
      api: { interceptApi: (request) => (request.path.endsWith('/messages') ? pending.promise : undefined) },
    });

    expect(screen.getByText('불러오는 중…')).toBeTruthy();
    pending.resolve(jsonResponse({ items: [makeSessionMessage({ content: '늦게 도착' })], nextBefore: null }));
    expect(await screen.findByText('늦게 도착')).toBeTruthy();
    expect(screen.queryByText('불러오는 중…')).toBeNull();
  });

  it('메시지 조회가 실패하면 대화 화면은 그대로 두고 오류 + "다시 시도"를 보이며, 누르면 다시 불러온다', async () => {
    let failing = true;
    const { user } = await openSession({
      messages: [makeSessionMessage({ content: '복구된 인사' })],
      api: { interceptApi: (request) => (failing && request.path.endsWith('/messages') ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) },
    });

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('메시지를 불러오지 못했습니다.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '나의 대화' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '대화 삭제' })).toBeTruthy();

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('복구된 인사')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('삭제 (AC27)', () => {
  it('"대화 삭제"는 표시 제목이 든 확인 대화상자를 열고 "취소"에 포커스하며, 취소하면 요청 없이 닫히고 포커스가 버튼으로 돌아간다', async () => {
    const { user, api } = await openSession();
    const trigger = asButton(screen.getByRole('button', { name: '대화 삭제' }));

    await user.click(trigger);

    const dialog = screen.getByRole('dialog', { name: '대화 삭제' });
    expect(within(dialog).getByText('‘나의 대화’ 대화를 삭제할까요?')).toBeTruthy();
    expect(within(dialog).getByText('되돌릴 수 없습니다.')).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '취소' }));

    await user.click(within(dialog).getByRole('button', { name: '취소' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
    expect(api.mutations()).toEqual([]);
  });

  it('저장된 제목이 비어 있으면 확인 문구에 기본 제목을 쓴다', async () => {
    const { user } = await openSession({ session: { title: '' } });

    await user.click(screen.getByRole('button', { name: '대화 삭제' }));

    expect(within(screen.getByRole('dialog', { name: '대화 삭제' })).getByText(`‘${DEFAULT_TITLE}’ 대화를 삭제할까요?`)).toBeTruthy();
  });

  it('"삭제"를 누르면 DELETE 한 번 후 홈으로 이동해 "‘제목’ 대화를 삭제했습니다."를 알리고 "캐릭터" 제목에 포커스한다. 삭제된 대화를 다시 요청하지 않는다', async () => {
    const { user, api, session, router } = await openSession();
    await user.click(screen.getByRole('button', { name: '대화 삭제' }));

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    const heading = await screen.findByRole('heading', { level: 2, name: '캐릭터' });
    expect(router.state.location.pathname).toBe('/');
    expect(await screen.findByText('‘나의 대화’ 대화를 삭제했습니다.')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expect(api.mutations().map((request) => `${request.method} ${request.path}`)).toEqual([`DELETE /api/sessions/${session.id}`]);
    // 홈이 최근 대화를 불러오면 삭제한 대화는 목록에 없다
    expect(await screen.findByText('아직 대화가 없습니다.')).toBeTruthy();
    const calls = api.calls();
    const afterDelete = calls.slice(calls.indexOf(`DELETE /api/sessions/${session.id}`) + 1);
    expect(afterDelete).not.toContain(`GET /api/sessions/${session.id}`);
    expect(afterDelete).not.toContain(`GET /api/sessions/${session.id}/messages`);
    expect(afterDelete).toContain('GET /api/sessions?limit=20');
  });

  it('삭제 요청 중에는 두 버튼이 aria-disabled이고 반복 클릭과 Esc를 무시하며 DELETE는 한 번이다', async () => {
    const pending = deferred<Response>();
    const { user, api } = await openSession({
      api: { interceptApi: (request) => (request.method === 'DELETE' ? pending.promise : undefined) },
    });
    await user.click(screen.getByRole('button', { name: '대화 삭제' }));
    const dialog = screen.getByRole('dialog');
    const confirm = asButton(within(dialog).getByRole('button', { name: '삭제' }));
    const cancel = asButton(within(dialog).getByRole('button', { name: '취소' }));

    await user.click(confirm);

    await waitFor(() => {
      expect(confirm.getAttribute('aria-disabled')).toBe('true');
    });
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    await user.click(confirm);
    await user.click(cancel);
    expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(api.mutations()).toHaveLength(1);

    await act(async () => {
      pending.resolve(new Response(null, { status: 204 }));
      await pending.promise;
    });
    expect(await screen.findByText('‘나의 대화’ 대화를 삭제했습니다.')).toBeTruthy();
    expect(api.mutations()).toHaveLength(1);
  });

  it('이미 삭제된 대화(404)이면 홈으로 이동해 "이미 삭제된 대화입니다."를 알린다', async () => {
    const { user, api, session, router } = await openSession();
    api.deleteSessionElsewhere(session.id);
    await user.click(screen.getByRole('button', { name: '대화 삭제' }));

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('이미 삭제된 대화입니다.')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByText(/대화를 삭제했습니다/)).toBeNull();
    expect(api.mutations()).toHaveLength(1);
  });

  it('삭제가 실패하면 대화상자 안에 오류를 보이고 닫히지 않으며, 다시 눌러 성공할 수 있다', async () => {
    let failing = true;
    const { user, api } = await openSession({
      api: { interceptApi: (request) => (failing && request.method === 'DELETE' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) },
    });
    await user.click(screen.getByRole('button', { name: '대화 삭제' }));

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    const alert = await within(screen.getByRole('dialog')).findByRole('alert');
    expect(alert.textContent).toBe('삭제하지 못했습니다. 잠시 후 다시 시도하세요.');
    expect(screen.getByRole('heading', { level: 2, name: '나의 대화' })).toBeTruthy();

    failing = false;
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('‘나의 대화’ 대화를 삭제했습니다.')).toBeTruthy();
    expect(api.mutations()).toHaveLength(2);
  });
});

describe('찾을 수 없음과 불러오기 실패', () => {
  it('API가 404이면 "대화를 찾을 수 없습니다"와 "홈으로 이동"을 보이고 재시도하지 않는다 (제목/삭제 버튼 없음)', async () => {
    const user = userEvent.setup();
    const api = stubAppApi();
    const id = globalThis.crypto.randomUUID();
    await renderAppAt(`/sessions/${id}`);

    expect(await screen.findByRole('heading', { level: 2, name: '대화를 찾을 수 없습니다' })).toBeTruthy();
    expect(screen.getByText('삭제되었거나 존재하지 않는 대화입니다.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '대화 삭제' })).toBeNull();
    expect(screen.queryByRole('button', { name: '제목 수정' })).toBeNull();
    expect(api.calls()).toEqual([`GET /api/sessions/${id}`]);

    await user.click(within(screen.getByRole('main')).getByRole('link', { name: '홈으로 이동' }));
    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
  });

  it('조회가 실패하면 role=alert "대화를 불러오지 못했습니다."와 "다시 시도"를 보이고, 누르면 다시 불러온다', async () => {
    const user = userEvent.setup();
    const session = makeSession({ title: '복구된 대화', createdAt: CREATED_AT });
    let failing = true;
    stubAppApi([], {
      sessions: [session],
      interceptApi: (request) => (failing && request.path === `/api/sessions/${session.id}` ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    await renderAppAt(`/sessions/${session.id}`);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('대화를 불러오지 못했습니다.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '대화를 찾을 수 없습니다' })).toBeNull();

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('heading', { level: 2, name: '복구된 대화' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('불러오는 동안 "불러오는 중…"만 보인다', async () => {
    const pending = deferred<Response>();
    const session = makeSession();
    stubAppApi([], { sessions: [session], interceptApi: (request) => (request.path === `/api/sessions/${session.id}` ? pending.promise : undefined) });
    await renderAppAt(`/sessions/${session.id}`);

    expect(screen.getByText('불러오는 중…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '대화 삭제' })).toBeNull();
  });
});

describe('제목과 모델 저장이 겹칠 때 (useUpdateSession)', () => {
  const NEW_TITLE = '겹친 저장 제목';
  const NEW_MODEL = 'exaone-3.5-7.8b';
  const NEW_MODEL_STATUS = `다음 응답부터 ${NEW_MODEL}을 사용합니다`;

  // 요청이 잠시 쌓일 수 있도록 마이크로태스크와 짧은 타이머를 비운다 (보내지 않았다는 부정 단언 전에 쓴다)
  const settle = (): Promise<void> =>
    act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 30);
      });
    });

  interface HeldPatch {
    readonly body: ReturnType<typeof UpdateSessionRequestSchema.parse>;
    readonly path: string;
    readonly response: Deferred<Response>;
  }

  // PATCH 응답과 (원하면) 대화 목록 GET 응답을 각각 손으로 풀어 줄 수 있는 대역 서버.
  // 서버는 PATCH를 보낸 순서대로 처리하고, 응답은 처리한 시점의 전체 대화 상태이다 (release에서 적용한다).
  function makeHeldServer(initial: readonly Session[]) {
    const state = new Map<string, Session>(initial.map((session) => [session.id, session]));
    const patches: HeldPatch[] = [];
    const heldLists: Deferred<Response>[] = [];
    const gate = { holdLists: false };

    const intercept = (request: { readonly method: string; readonly path: string; readonly body?: unknown }): Promise<Response> | undefined => {
      const detailId = [...state.keys()].find((id) => request.path === `/api/sessions/${id}`);
      if (request.method === 'PATCH' && detailId !== undefined) {
        const response = deferred<Response>();
        patches.push({ body: UpdateSessionRequestSchema.parse(request.body), path: request.path, response });
        return response.promise;
      }
      if (request.method === 'GET' && gate.holdLists && (request.path === '/api/sessions' || request.path.startsWith('/api/sessions?'))) {
        const held = deferred<Response>();
        heldLists.push(held);
        return held.promise;
      }
      return undefined;
    };

    const apply = (patch: HeldPatch): Session => {
      const id = patch.path.slice('/api/sessions/'.length);
      const current = state.get(id);
      if (current === undefined) {
        throw new Error('unknown session');
      }
      const updated: Session = {
        ...current,
        ...(patch.body.title === undefined ? {} : { title: patch.body.title }),
        ...(patch.body.modelProfileId === undefined ? {} : { modelProfileId: patch.body.modelProfileId }),
      };
      state.set(id, updated);
      return updated;
    };

    const release = async (index: number): Promise<Session> => {
      const patch = patches[index];
      if (patch === undefined) {
        throw new Error(`PATCH #${String(index)} was not sent`);
      }
      const updated = apply(patch);
      await act(async () => {
        patch.response.resolve(jsonResponse(updated));
        await patch.response.promise;
      });
      return updated;
    };

    const fail = async (index: number): Promise<void> => {
      const patch = patches[index];
      if (patch === undefined) {
        throw new Error(`PATCH #${String(index)} was not sent`);
      }
      await act(async () => {
        patch.response.resolve(apiErrorResponse(500, 'INTERNAL', 'Internal server error'));
        await patch.response.promise;
      });
    };

    const releaseList = async (index: number): Promise<void> => {
      const held = heldLists[index];
      if (held === undefined) {
        throw new Error(`list GET #${String(index)} was not held`);
      }
      await act(async () => {
        held.resolve(jsonResponse({ items: [] }));
        await held.promise;
      });
    };

    return { state, patches, heldLists, gate, intercept, release, fail, releaseList };
  }

  // 대화 화면은 대화 목록을 구독하지 않으므로, 목록이 열려 있는 화면(홈 등)을 흉내 내려고 활성 구독을 하나 둔다.
  async function watchSessionList(queryClient: QueryClient): Promise<void> {
    const observer = new QueryObserver(queryClient, {
      queryKey: sessionListQueryKey({}),
      queryFn: ({ signal }) => fetchSessions({}, signal),
    });
    const unsubscribe = observer.subscribe(() => undefined);
    onTestFinished(unsubscribe);
    await waitFor(() => {
      expect(observer.getCurrentResult().isSuccess).toBe(true);
    });
  }

  async function openOverlapping() {
    const holder: { server: ReturnType<typeof makeHeldServer> | undefined } = { server: undefined };
    const opened = await openSession({
      api: {
        models: allInstalledModels(),
        interceptApi: (request) => holder.server?.intercept(request),
      },
    });
    const server = makeHeldServer([opened.session]);
    holder.server = server;
    await watchSessionList(opened.queryClient);

    const detailPath = `/api/sessions/${opened.session.id}`;
    const count = (call: string): number => opened.api.calls().filter((item) => item === call).length;
    const select = await readyModelSelect();

    const startTitleSave = async (): Promise<void> => {
      await opened.user.click(screen.getByRole('button', { name: '제목 수정' }));
      const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
      await opened.user.clear(input);
      await opened.user.type(input, `${NEW_TITLE}{Enter}`);
      await screen.findByRole('button', { name: '저장 중…' });
    };
    const startModelChange = async (): Promise<void> => {
      await opened.user.selectOptions(select, NEW_MODEL);
    };
    return {
      ...opened,
      server,
      select,
      detailPath,
      startTitleSave,
      startModelChange,
      detailGets: (): number => count(`GET ${detailPath}`),
      listGets: (): number => count('GET /api/sessions'),
      patchCount: (): number => opened.api.mutations().length,
    };
  }

  it('대조군: 겹치지 않는 제목 저장 뒤 모델 저장은 각자 응답으로 캐시를 바꾸고 상세를 다시 불러오지 않는다', async () => {
    const { user, api, session } = await openSession({ api: { models: allInstalledModels() } });
    const select = await readyModelSelect();
    await user.click(screen.getByRole('button', { name: '제목 수정' }));
    const input = asInput(screen.getByRole('textbox', { name: '대화 제목' }));
    await user.clear(input);
    await user.type(input, `${NEW_TITLE}{Enter}`);
    expect(await screen.findByRole('heading', { level: 2, name: NEW_TITLE })).toBeTruthy();

    await user.selectOptions(select, NEW_MODEL);

    await waitFor(() => {
      expect(modelStatus().textContent).toBe(NEW_MODEL_STATUS);
    });
    expect(select.value).toBe(NEW_MODEL);
    expect(screen.getByRole('heading', { level: 2, name: NEW_TITLE })).toBeTruthy();
    expect(api.mutations()).toHaveLength(2);
    expect(api.calls().filter((call) => call === `GET /api/sessions/${session.id}`)).toHaveLength(1);
  });

  it('제목 저장 중에 모델을 바꾸면 모델 PATCH는 제목 PATCH가 끝난 뒤 한 번 보내지고, 최종 화면에 두 값이 모두 보이며 상세를 다시 불러오지 않는다', async () => {
    const view = await openOverlapping();
    expect(view.detailGets()).toBe(1);

    await view.startTitleSave();
    expect(view.patchCount()).toBe(1);
    await view.startModelChange();
    await settle();

    // 모델 변경은 대기 중이다: 두 번째 PATCH 없음, 선택 상자는 낙관적 값과 aria-busy, 상태 알림 없음
    expect(view.patchCount()).toBe(1);
    expect(view.api.mutations()[0]?.body).toEqual({ title: NEW_TITLE });
    expect(view.select.value).toBe(NEW_MODEL);
    expect(view.select.getAttribute('aria-busy')).toBe('true');
    expect(modelStatus().textContent).toBe('');
    expect(screen.queryByText(NEW_MODEL_STATUS)).toBeNull();

    // 첫 PATCH(제목)와 그 뒤 목록 다시 불러오기가 끝나면 모델 PATCH가 정확히 한 번 나간다
    await view.server.release(0);
    await waitFor(() => {
      expect(view.patchCount()).toBe(2);
    });
    expect(view.api.mutations()[1]?.body).toEqual({ modelProfileId: NEW_MODEL });
    expect(await screen.findByRole('heading', { level: 2, name: NEW_TITLE })).toBeTruthy();
    expect(view.select.getAttribute('aria-busy')).toBe('true');
    expect(modelStatus().textContent).toBe('');

    await view.server.release(1);

    await waitFor(() => {
      expect(modelStatus().textContent).toBe(NEW_MODEL_STATUS);
    });
    await waitFor(() => {
      expect(view.select.getAttribute('aria-busy')).toBe('false');
    });
    expect(screen.getByRole('heading', { level: 2, name: NEW_TITLE })).toBeTruthy();
    expect(view.select.value).toBe(NEW_MODEL);
    expect(view.patchCount()).toBe(2);
    expect(view.detailGets()).toBe(1);
    expect(view.listGets()).toBe(3);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(view.queryClient.getQueryData(sessionQueryKey(view.session.id))).toEqual(view.server.state.get(view.session.id));
  });

  it('모델 저장 중에 제목을 저장하면 제목 PATCH는 모델 PATCH가 끝난 뒤 한 번 보내지고, 최종 화면에 두 값이 모두 보이며 상세를 다시 불러오지 않는다', async () => {
    const view = await openOverlapping();
    expect(view.detailGets()).toBe(1);

    await view.startModelChange();
    expect(view.patchCount()).toBe(1);
    expect(view.api.mutations()[0]?.body).toEqual({ modelProfileId: NEW_MODEL });
    await view.startTitleSave();
    await settle();

    // 제목 저장은 대기 중이다 ("저장 중…"): 두 번째 PATCH 없음, 제목은 아직 옛 값
    expect(view.patchCount()).toBe(1);
    expect(screen.getByRole('heading', { level: 2, name: '나의 대화' })).toBeTruthy();
    expect(view.select.value).toBe(NEW_MODEL);
    expect(view.select.getAttribute('aria-busy')).toBe('true');
    expect(modelStatus().textContent).toBe('');

    await view.server.release(0);
    await waitFor(() => {
      expect(view.patchCount()).toBe(2);
    });
    expect(view.api.mutations()[1]?.body).toEqual({ title: NEW_TITLE });
    await waitFor(() => {
      expect(modelStatus().textContent).toBe(NEW_MODEL_STATUS);
    });
    expect(screen.getByRole('button', { name: '저장 중…' })).toBeTruthy();

    await view.server.release(1);

    expect(await screen.findByRole('heading', { level: 2, name: NEW_TITLE })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: '대화 제목' })).toBeNull();
    await waitFor(() => {
      expect(view.select.getAttribute('aria-busy')).toBe('false');
    });
    expect(view.select.value).toBe(NEW_MODEL);
    expect(modelStatus().textContent).toBe(NEW_MODEL_STATUS);
    expect(view.patchCount()).toBe(2);
    expect(view.detailGets()).toBe(1);
    expect(view.listGets()).toBe(3);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(view.queryClient.getQueryData(sessionQueryKey(view.session.id))).toEqual(view.server.state.get(view.session.id));
  });

  it('회귀: 첫 변경 뒤 목록 다시 불러오기가 끝나기 전에는 두 번째 PATCH를 보내지 않고, 목록이 끝나면 두 값이 모두 캐시와 화면에 남는다', async () => {
    const view = await openOverlapping();
    await view.startTitleSave();
    await view.startModelChange();
    await settle();
    expect(view.patchCount()).toBe(1);

    // 첫 PATCH가 끝난 뒤의 목록 GET을 붙잡아 둔다
    view.server.gate.holdLists = true;
    const listsBefore = view.listGets();
    await view.server.release(0);
    await waitFor(() => {
      expect(view.listGets()).toBe(listsBefore + 1);
    });
    await settle();

    // 목록이 끝나지 않았으므로 두 번째 PATCH는 아직 없고, 첫 응답은 이미 캐시에 있다
    expect(view.patchCount()).toBe(1);
    expect(view.server.heldLists).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 2, name: NEW_TITLE })).toBeTruthy();
    expect(view.select.value).toBe(NEW_MODEL);
    expect(view.select.getAttribute('aria-busy')).toBe('true');
    expect(modelStatus().textContent).toBe('');

    view.server.gate.holdLists = false;
    await view.server.releaseList(0);
    await waitFor(() => {
      expect(view.patchCount()).toBe(2);
    });
    expect(view.api.mutations()[1]?.body).toEqual({ modelProfileId: NEW_MODEL });

    await view.server.release(1);

    await waitFor(() => {
      expect(modelStatus().textContent).toBe(NEW_MODEL_STATUS);
    });
    await waitFor(() => {
      expect(view.select.getAttribute('aria-busy')).toBe('false');
    });
    expect(screen.getByRole('heading', { level: 2, name: NEW_TITLE })).toBeTruthy();
    expect(view.select.value).toBe(NEW_MODEL);
    expect(view.queryClient.getQueryData(sessionQueryKey(view.session.id))).toEqual({
      ...view.session,
      title: NEW_TITLE,
      modelProfileId: ModelProfileIdSchema.parse(NEW_MODEL),
    });
    expect(view.detailGets()).toBe(1);
    expect(view.patchCount()).toBe(2);
  });

  it('첫 번째(제목) PATCH가 실패해도 대기 중이던 모델 PATCH는 이어서 보내지고, 제목은 오류를 보이고 모델은 바뀐다', async () => {
    const view = await openOverlapping();
    await view.startTitleSave();
    await view.startModelChange();
    await settle();
    expect(view.patchCount()).toBe(1);

    await view.server.fail(0);

    expect((await screen.findByRole('alert')).textContent).toBe(TITLE_SAVE_FAILED);
    await waitFor(() => {
      expect(view.patchCount()).toBe(2);
    });
    expect(view.api.mutations()[1]?.body).toEqual({ modelProfileId: NEW_MODEL });
    // 모델 응답을 기다리는 동안에도 제목 오류는 남고, 제목은 옛 값이다
    expect(screen.getByRole('alert').textContent).toBe(TITLE_SAVE_FAILED);
    expect(view.select.getAttribute('aria-busy')).toBe('true');

    await view.server.release(1);

    await waitFor(() => {
      expect(modelStatus().textContent).toBe(NEW_MODEL_STATUS);
    });
    await waitFor(() => {
      expect(view.select.getAttribute('aria-busy')).toBe('false');
    });
    expect(view.select.value).toBe(NEW_MODEL);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toBe(TITLE_SAVE_FAILED);
    expect(screen.getByRole('textbox', { name: '대화 제목' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '나의 대화' })).toBeTruthy();
    expect(view.queryClient.getQueryData(sessionQueryKey(view.session.id))).toEqual({
      ...view.session,
      modelProfileId: ModelProfileIdSchema.parse(NEW_MODEL),
    });
    expect(view.detailGets()).toBe(1);
    expect(view.patchCount()).toBe(2);
  });

  it('서로 다른 두 대화의 변경도 차례로 보내지고, 각 대화의 상세 캐시는 자기 서버 상태로 끝나며 아무것도 사라지지 않는다', async () => {
    const first = makeSession({ title: '첫째 원래 제목' });
    const second = makeSession({ title: '둘째 원래 제목' });
    const server = makeHeldServer([first, second]);
    const api = stubAppApi([], { sessions: [first, second], models: allInstalledModels(), interceptApi: (request) => server.intercept(request) });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(sessionQueryKey(first.id), first);
    queryClient.setQueryData(sessionQueryKey(second.id), second);
    await watchSessionList(queryClient);
    const wrapper = ({ children }: { readonly children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => [useUpdateSession(), useUpdateSession(), useUpdateSession()] as const, { wrapper });
    const newModel = ModelProfileIdSchema.parse(NEW_MODEL);

    // 첫째 제목 -> 둘째 제목 -> 첫째 모델 순서로 겹쳐서 요청한다
    act(() => {
      result.current[0].mutate({ id: first.id, request: { title: '첫째 새 제목' } });
      result.current[1].mutate({ id: second.id, request: { title: '둘째 새 제목' } });
      result.current[2].mutate({ id: first.id, request: { modelProfileId: newModel } });
    });
    await settle();

    expect(server.patches).toHaveLength(1);
    expect(result.current.map((mutation) => mutation.isPending)).toEqual([true, true, true]);

    await server.release(0);
    await waitFor(() => {
      expect(server.patches).toHaveLength(2);
    });
    expect(server.patches[1]?.path).toBe(`/api/sessions/${second.id}`);
    expect(queryClient.getQueryData(sessionQueryKey(first.id))).toEqual({ ...first, title: '첫째 새 제목' });
    expect(queryClient.getQueryData(sessionQueryKey(second.id))).toEqual(second);

    await server.release(1);
    await waitFor(() => {
      expect(server.patches).toHaveLength(3);
    });
    expect(server.patches[2]?.path).toBe(`/api/sessions/${first.id}`);
    expect(queryClient.getQueryData(sessionQueryKey(second.id))).toEqual({ ...second, title: '둘째 새 제목' });

    await server.release(2);
    await waitFor(() => {
      expect(result.current.map((mutation) => mutation.isPending)).toEqual([false, false, false]);
    });

    expect(queryClient.getQueryData(sessionQueryKey(first.id))).toEqual({ ...first, title: '첫째 새 제목', modelProfileId: newModel });
    expect(queryClient.getQueryData(sessionQueryKey(second.id))).toEqual({ ...second, title: '둘째 새 제목' });
    expect(result.current.map((mutation) => mutation.isSuccess)).toEqual([true, true, true]);
    expect(api.calls().filter((call) => call === `GET /api/sessions/${first.id}` || call === `GET /api/sessions/${second.id}`)).toHaveLength(0);
    expect(api.mutations()).toHaveLength(3);
  });
});
