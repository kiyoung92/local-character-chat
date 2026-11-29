import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserHistory } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAppRouter } from '../src/router';
import { jsonResponse, makeCharacter, renderAppAt, stubCharacterApi } from './support';
import type { CharacterApiOptions } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 저장하지 않은 변경 보호 (Q7a): 앱 안 이동은 확인 대화상자("나가기"/"계속 편집")로, 새로고침/탭 닫기는 beforeunload로 막는다.
// 저장/삭제 성공 뒤 이동은 막지 않는다.

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

const GUARD_TITLE = '저장하지 않은 변경 사항';

// 설정 화면으로 가는 이동은 페르소나 목록 요청이 따라오므로 응답을 만들어 둔다
const withPersonas: CharacterApiOptions = {
  intercept: (request) => (request.path === '/api/personas' ? jsonResponse({ items: [] }) : undefined),
};

function textbox(name: string): HTMLInputElement | HTMLTextAreaElement {
  const element = screen.getByRole('textbox', { name });
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    return element;
  }
  throw new Error(`${name} is not a text field`);
}

function setValue(name: string, value: string): void {
  fireEvent.change(textbox(name), { target: { value } });
}

function guardDialog(): HTMLElement | null {
  return screen.queryByRole('dialog', { name: GUARD_TITLE });
}

async function openNew(options: CharacterApiOptions = withPersonas) {
  const api = stubCharacterApi([], options);
  const rendered = await renderAppAt('/characters/new');
  return { api, ...rendered };
}

async function openEdit(options: CharacterApiOptions = withPersonas) {
  const character = makeCharacter({ name: '예시 캐릭터', currentVersion: { versionNo: 2, description: '기존 설명' } });
  const api = stubCharacterApi([character], options);
  const rendered = await renderAppAt(`/characters/${character.id}/edit`);
  await screen.findByRole('heading', { level: 2, name: '‘예시 캐릭터’ 편집' });
  return { api, character, ...rendered };
}

function menuLink(name: string): HTMLElement {
  return within(screen.getByRole('navigation', { name: '주요 메뉴' })).getByRole('link', { name });
}

describe('이동 차단 대화상자', () => {
  it('변경이 없으면 다른 화면으로 바로 이동한다 (대화상자 없음)', async () => {
    const user = userEvent.setup();
    const { router } = await openNew();

    await user.click(menuLink('설정'));

    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(guardDialog()).toBeNull();
    expect(router.state.location.pathname).toBe('/settings');
  });

  it('입력이 있으면 이동을 막고 안내 대화상자를 보여준다: 제목, 설명, "나가기"/"계속 편집", 포커스는 "계속 편집"', async () => {
    const user = userEvent.setup();
    const { router } = await openNew();
    await user.type(textbox('이름'), '쓰던 이름');

    await user.click(menuLink('설정'));

    const dialog = await screen.findByRole('dialog', { name: GUARD_TITLE });
    expect(within(dialog).getByText('저장하지 않은 변경 사항이 있습니다. 이 페이지를 나가면 입력한 내용이 사라집니다.')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '나가기' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '계속 편집' })).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '계속 편집' }));
    expect(router.state.location.pathname).toBe('/characters/new');
    expect(screen.queryByRole('heading', { level: 2, name: '설정' })).toBeNull();
  });

  it('"계속 편집"을 누르면 머무르고 입력은 그대로이다. 다시 이동을 시도하면 다시 묻는다', async () => {
    const user = userEvent.setup();
    const { router } = await openNew();
    await user.type(textbox('이름'), '쓰던 이름');
    await user.click(menuLink('설정'));

    await user.click(within(await screen.findByRole('dialog', { name: GUARD_TITLE })).getByRole('button', { name: '계속 편집' }));

    await waitFor(() => {
      expect(guardDialog()).toBeNull();
    });
    expect(router.state.location.pathname).toBe('/characters/new');
    expect(textbox('이름')).toHaveProperty('value', '쓰던 이름');

    await user.click(menuLink('설정'));
    expect(await screen.findByRole('dialog', { name: GUARD_TITLE })).toBeTruthy();
  });

  it('Esc(cancel 이벤트)도 "계속 편집"과 같다', async () => {
    const user = userEvent.setup();
    const { router } = await openNew();
    await user.type(textbox('이름'), '쓰던 이름');
    await user.click(menuLink('설정'));
    const dialog = await screen.findByRole('dialog', { name: GUARD_TITLE });

    fireEvent(dialog, new Event('cancel', { cancelable: true }));

    await waitFor(() => {
      expect(guardDialog()).toBeNull();
    });
    expect(router.state.location.pathname).toBe('/characters/new');
    expect(textbox('이름')).toHaveProperty('value', '쓰던 이름');
  });

  it('"나가기"를 누르면 입력을 버리고 원래 가려던 화면으로 이동한다', async () => {
    const user = userEvent.setup();
    const { router, api } = await openNew();
    await user.type(textbox('이름'), '쓰던 이름');
    await user.click(menuLink('설정'));

    await user.click(within(await screen.findByRole('dialog', { name: GUARD_TITLE })).getByRole('button', { name: '나가기' }));

    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings');
    expect(guardDialog()).toBeNull();
    expect(api.mutations()).toEqual([]);
  });

  it('폼 안의 "취소" 링크와 제목 링크도 같은 확인을 거친다', async () => {
    const user = userEvent.setup();
    const { router } = await openNew();
    setValue('설명', '쓰던 설명');

    await user.click(screen.getByRole('link', { name: '취소' }));
    await user.click(within(await screen.findByRole('dialog', { name: GUARD_TITLE })).getByRole('button', { name: '나가기' }));
    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
  });

  it('입력을 모두 지워 처음 상태로 돌아가면(만들기: 이름/내용이 비어 있음) 막지 않는다', async () => {
    const user = userEvent.setup();
    await openNew();
    await user.type(textbox('이름'), 'a');
    setValue('이름', '');

    await user.click(menuLink('설정'));

    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(guardDialog()).toBeNull();
  });

  it('목록 항목 추가, 언어 변경도 변경으로 본다', async () => {
    const user = userEvent.setup();
    await openNew();
    await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));

    await user.click(menuLink('설정'));

    expect(await screen.findByRole('dialog', { name: GUARD_TITLE })).toBeTruthy();
  });
});

describe('편집 화면의 변경 기준', () => {
  it('바꾸지 않았으면 막지 않는다', async () => {
    const user = userEvent.setup();
    await openEdit();

    await user.click(menuLink('설정'));

    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(guardDialog()).toBeNull();
  });

  it('바꿨다가 원래 값으로 되돌리면 막지 않는다. 이름 앞뒤 공백만 바꾼 것도 변경이 아니다', async () => {
    const user = userEvent.setup();
    await openEdit();
    setValue('설명', '바뀐 설명');
    setValue('설명', '기존 설명');
    setValue('이름', '  예시 캐릭터  ');

    await user.click(menuLink('설정'));

    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(guardDialog()).toBeNull();
  });

  it('바꾸면 막고, "나가기"로 나가면 서버에는 아무것도 보내지 않는다', async () => {
    const user = userEvent.setup();
    const { api } = await openEdit();
    setValue('설명', '바뀐 설명');

    await user.click(menuLink('설정'));
    await user.click(within(await screen.findByRole('dialog', { name: GUARD_TITLE })).getByRole('button', { name: '나가기' }));

    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(api.mutations()).toEqual([]);
  });

  it('저장이 실패해 편집 화면에 남아 있으면 계속 막는다 (409)', async () => {
    const user = userEvent.setup();
    const { api, character } = await openEdit();
    api.publishElsewhere(character.id);
    setValue('설명', '바뀐 설명');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByText('다른 곳에서 이 캐릭터가 먼저 저장되었습니다. 입력한 내용은 그대로 있습니다.');

    await user.click(menuLink('설정'));

    expect(await screen.findByRole('dialog', { name: GUARD_TITLE })).toBeTruthy();
  });

  it('"최신 버전 불러오기"로 폼을 서버 값으로 되돌리면 더 이상 막지 않는다', async () => {
    const user = userEvent.setup();
    const { api, character } = await openEdit();
    api.publishElsewhere(character.id);
    setValue('설명', '바뀐 설명');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('button', { name: '최신 버전 불러오기' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '불러오기' }));
    await screen.findByText('최신 버전을 불러왔습니다');

    await user.click(menuLink('설정'));

    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(guardDialog()).toBeNull();
  });
});

describe('저장/삭제 뒤 이동은 막지 않는다', () => {
  it('만들기 저장 성공 -> 상세로 이동 (대화상자 없음), 이후 상세에서 떠날 때도 막지 않는다', async () => {
    const user = userEvent.setup();
    const { router } = await openNew();
    await user.type(textbox('이름'), '저장할 이름');
    setValue('설명', '저장할 설명');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByRole('heading', { level: 2, name: '저장할 이름' })).toBeTruthy();
    expect(guardDialog()).toBeNull();
    expect(router.state.location.pathname).toMatch(/^\/characters\/[0-9a-f-]{36}$/);

    await user.click(menuLink('설정'));
    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(guardDialog()).toBeNull();
  });

  it('편집 저장 성공(버전 발행 + 이름 변경) -> 상세로 이동 (대화상자 없음)', async () => {
    const user = userEvent.setup();
    const { character, router } = await openEdit();
    setValue('설명', '바뀐 설명');
    setValue('이름', '바뀐 이름');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByRole('heading', { level: 2, name: '바뀐 이름' })).toBeTruthy();
    expect(guardDialog()).toBeNull();
    expect(router.state.location.pathname).toBe(`/characters/${character.id}`);
  });

  it('저장 -> 상세 -> 삭제 -> 홈까지 어느 이동에서도 이동 확인 대화상자가 뜨지 않는다', async () => {
    const user = userEvent.setup();
    const { router } = await openNew();
    await user.type(textbox('이름'), '지울 예시');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByRole('heading', { level: 2, name: '지울 예시' });

    await user.click(screen.getByRole('button', { name: '캐릭터 삭제' }));
    await user.click(within(screen.getByRole('dialog', { name: '캐릭터 삭제' })).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('‘지울 예시’ 캐릭터를 삭제했습니다.')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
    expect(guardDialog()).toBeNull();
  });
});

// 실제 브라우저 히스토리(createBrowserHistory)로 beforeunload와 뒤로 가기를 확인한다.
// (메모리 히스토리는 beforeunload 리스너와 popstate가 없다)
describe('브라우저 히스토리: beforeunload (새로고침/탭 닫기)와 뒤로 가기', () => {
  let destroy: (() => void) | undefined;

  afterEach(() => {
    destroy?.();
    destroy = undefined;
    window.history.replaceState(null, '', '/');
  });

  async function renderWithBrowserHistory(path: string, initial: Parameters<typeof stubCharacterApi>[0] = [], options: CharacterApiOptions = withPersonas) {
    vi.stubGlobal('scrollTo', vi.fn());
    const api = stubCharacterApi(initial, options);
    window.history.replaceState(null, '', path);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0, gcTime: 0 } } });
    const history = createBrowserHistory();
    destroy = () => {
      history.destroy();
    };
    const router = createAppRouter({ queryClient, history });
    await router.load();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    return { api, router };
  }

  // 취소되면(브라우저 경고가 뜨면) true
  function fireBeforeUnload(): boolean {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  it('만들기: 변경이 있으면 beforeunload가 취소되고, 처음 상태로 돌아오면 취소되지 않는다', async () => {
    await renderWithBrowserHistory('/characters/new');
    expect(fireBeforeUnload()).toBe(false);

    setValue('이름', '쓰던 이름');
    expect(fireBeforeUnload()).toBe(true);

    setValue('이름', '');
    expect(fireBeforeUnload()).toBe(false);
  });

  it('편집: 변경 여부에 따라 켜지고 꺼진다', async () => {
    const character = makeCharacter({ name: '예시 캐릭터', currentVersion: { description: '기존 설명' } });
    await renderWithBrowserHistory(`/characters/${character.id}/edit`, [character]);
    await screen.findByRole('heading', { level: 2, name: '‘예시 캐릭터’ 편집' });
    expect(fireBeforeUnload()).toBe(false);

    setValue('설명', '바뀐 설명');
    expect(fireBeforeUnload()).toBe(true);

    setValue('설명', '기존 설명');
    expect(fireBeforeUnload()).toBe(false);
  });

  it('저장에 성공해 상세로 이동한 뒤에는 beforeunload를 막지 않는다', async () => {
    const user = userEvent.setup();
    await renderWithBrowserHistory('/characters/new');
    await user.type(textbox('이름'), '저장할 이름');
    expect(fireBeforeUnload()).toBe(true);

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByRole('heading', { level: 2, name: '저장할 이름' })).toBeTruthy();
    expect(fireBeforeUnload()).toBe(false);
  });

  it('"나가기"로 편집기를 떠난 뒤에는 beforeunload를 막지 않는다 (차단기 해제)', async () => {
    const user = userEvent.setup();
    await renderWithBrowserHistory('/characters/new');
    setValue('이름', '쓰던 이름');
    await user.click(menuLink('설정'));
    await user.click(within(await screen.findByRole('dialog', { name: GUARD_TITLE })).getByRole('button', { name: '나가기' }));
    await screen.findByRole('heading', { level: 2, name: '설정' });

    expect(fireBeforeUnload()).toBe(false);
  });

  it('브라우저 뒤로 가기도 막고, "계속 편집"이면 머무른다', async () => {
    const user = userEvent.setup();
    const { router } = await renderWithBrowserHistory('/', [], withPersonas);
    await user.click(await screen.findByRole('link', { name: '캐릭터 만들기' }));
    await screen.findByRole('heading', { level: 2, name: '캐릭터 만들기' });
    setValue('설명', '쓰던 설명');

    act(() => {
      window.history.back();
    });

    const dialog = await screen.findByRole('dialog', { name: GUARD_TITLE });
    expect(router.state.location.pathname).toBe('/characters/new');
    await user.click(within(dialog).getByRole('button', { name: '계속 편집' }));
    await waitFor(() => {
      expect(guardDialog()).toBeNull();
    });
    expect(window.location.pathname).toBe('/characters/new');
    expect(textbox('설명')).toHaveProperty('value', '쓰던 설명');
  });
});
