import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  apiErrorResponse,
  asButton,
  deferred,
  jsonResponse,
  makePersona,
  renderAppAt,
  stubPersonaApi,
} from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// /settings 페르소나 관리 (AC2.3 ~ AC2.6): 빈 상태, 목록, 추가/수정 폼 검증, 기본 지정, 삭제 확인 대화상자, 포커스, 키보드

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

function addButton(): HTMLButtonElement {
  return asButton(screen.getByRole('button', { name: '페르소나 추가' }));
}

async function openSettings(...initial: Parameters<typeof makePersona>[0][]) {
  const personas = initial.map((overrides) => makePersona(overrides));
  const api = stubPersonaApi(personas);
  await renderAppAt('/settings');
  if (personas.length === 0) {
    await screen.findByText('아직 페르소나가 없습니다');
  } else {
    await screen.findAllByRole('heading', { level: 4 });
  }
  return { api, personas };
}

function listItem(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 4, name });
  const item = heading.closest('li');
  if (item === null) {
    throw new Error(`list item for ${name} not found`);
  }
  return item;
}

describe('기본 재시도 유지', () => {
  it('설정 화면의 페르소나 조회는 QueryClient 기본 재시도를 따른다: 첫 조회가 실패해도 재시도로 목록을 보여준다', async () => {
    const persona = makePersona({ name: '재시도로 불러온 페르소나' });
    let failedOnce = false;
    const api = stubPersonaApi([persona], {
      intercept: (request) => {
        if (request.method === 'GET' && !failedOnce) {
          failedOnce = true;
          return apiErrorResponse(500, 'INTERNAL', 'Internal server error');
        }
        return undefined;
      },
    });

    await renderAppAt('/settings', { retry: 1, retryDelay: 10 });

    expect(await screen.findByRole('heading', { level: 4, name: '재시도로 불러온 페르소나' })).toBeTruthy();
    expect(api.requests.filter((request) => request.method === 'GET')).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('로딩, 오류, 빈 상태 (AC2.6)', () => {
  it('"설정"(h2)과 "페르소나"(h3) 제목이 있다', async () => {
    await openSettings();

    expect(screen.getByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: '페르소나' })).toBeTruthy();
  });

  it('목록을 불러오는 동안 "불러오는 중…"을 보여준다', async () => {
    const pending = deferred<Response>();
    stubPersonaApi([], { intercept: () => pending.promise });
    await renderAppAt('/settings');

    expect(screen.getByText('불러오는 중…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '페르소나 추가' })).toBeNull();

    pending.resolve(jsonResponse({ items: [] }));
    expect(await screen.findByText('아직 페르소나가 없습니다')).toBeTruthy();
    expect(screen.queryByText('불러오는 중…')).toBeNull();
  });

  it('비어 있으면 안내 문구와 "페르소나 추가" 버튼이 하나만 있다', async () => {
    await openSettings();

    expect(screen.getByText('대화에서 쓸 페르소나를 추가하세요.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '페르소나 추가' })).toHaveLength(1);
    expect(screen.queryByRole('list', { name: '페르소나' })).toBeNull();
  });

  it('목록 조회가 실패하면 role=alert 오류와 "다시 시도"를 보여주고, 누르면 다시 불러온다', async () => {
    const user = userEvent.setup();
    let failing = true;
    const api = stubPersonaApi([], {
      intercept: (request) => (failing && request.method === 'GET' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    await renderAppAt('/settings');

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('페르소나 목록을 불러오지 못했습니다.');
    expect(screen.queryByRole('button', { name: '페르소나 추가' })).toBeNull();

    failing = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('아직 페르소나가 없습니다')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.requests.filter((request) => request.method === 'GET')).toHaveLength(2);
  });

  it('API에 연결할 수 없어도 같은 오류 안내를 보여준다', async () => {
    stubPersonaApi([], { intercept: () => Promise.reject(new TypeError('Failed to fetch')) });
    await renderAppAt('/settings');

    expect((await screen.findByRole('alert')).textContent).toContain('페르소나 목록을 불러오지 못했습니다.');
  });

  it('응답이 계약과 다르면(스키마 불일치) 오류 안내를 보여준다', async () => {
    stubPersonaApi([], { intercept: () => jsonResponse({ items: [{ id: 'not-a-uuid' }] }) });
    await renderAppAt('/settings');

    expect((await screen.findByRole('alert')).textContent).toContain('페르소나 목록을 불러오지 못했습니다.');
  });
});

describe('목록 표시', () => {
  it('이름(h4), 기본 배지, 설명 요약, 대화 수를 보여준다', async () => {
    await openSettings(
      { name: '첫째', description: '첫째 설명', isDefault: true, sessionCount: 3 },
      { name: '둘째', description: '', isDefault: false, sessionCount: 0 },
    );

    const first = within(listItem('첫째'));
    expect(first.getByText('기본')).toBeTruthy();
    expect(first.getByText('첫째 설명')).toBeTruthy();
    expect(first.getByText('대화 3개')).toBeTruthy();
    const second = within(listItem('둘째'));
    expect(second.queryByText('기본')).toBeNull();
    expect(second.getByText('대화 0개')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: '페르소나' })).getAllByRole('listitem')).toHaveLength(2);
  });

  it('설명이 100자를 넘으면 앞 100 코드 포인트만 보여주고 "…"을 붙인다 (이모지도 쪼개지 않는다)', async () => {
    await openSettings({ name: '긴 설명', description: '😀'.repeat(101) });

    const item = within(listItem('긴 설명'));
    expect(item.getByText(`${'😀'.repeat(100)}…`)).toBeTruthy();
    expect(item.queryByText('😀'.repeat(101))).toBeNull();
  });

  it('설명이 정확히 100자면 그대로 보여준다', async () => {
    await openSettings({ name: '경계', description: '가'.repeat(100) });

    expect(within(listItem('경계')).getByText('가'.repeat(100))).toBeTruthy();
  });

  it('설명이 비어 있으면 요약 줄을 만들지 않는다', async () => {
    await openSettings({ name: '설명 없음', description: '' });

    expect(listItem('설명 없음').querySelectorAll('p')).toHaveLength(1);
  });

  it('항목마다 이름이 들어간 접근 가능한 이름의 버튼이 있다 (수정, 기본 지정, 삭제)', async () => {
    await openSettings({ name: '예시 A', isDefault: false }, { name: '예시 B', isDefault: true });

    expect(screen.getByRole('button', { name: '예시 A 수정' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '예시 A 기본으로 설정' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '예시 A 삭제' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '예시 B 기본 해제' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '예시 B 기본으로 설정' })).toBeNull();
  });

  it('목록이 있으면 머리글의 "페르소나 추가" 버튼이 하나만 있다', async () => {
    await openSettings({ name: '예시' });

    expect(screen.getAllByRole('button', { name: '페르소나 추가' })).toHaveLength(1);
  });

  it('모든 버튼과 입력은 접근 가능한 이름이 있다 (추가 폼과 삭제 대화상자 포함)', async () => {
    const user = userEvent.setup();
    await openSettings({ name: '예시' });
    await user.click(addButton());
    await user.click(screen.getByRole('button', { name: '예시 삭제' }));

    for (const button of screen.getAllByRole('button')) {
      expect((button.getAttribute('aria-label') ?? button.textContent).trim(), button.outerHTML).not.toBe('');
    }
    expect(screen.getByRole('textbox', { name: '이름' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '설명' })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: '페르소나 삭제' })).toBeTruthy();
  });
});

describe('추가 (AC2.3)', () => {
  it('"페르소나 추가"를 누르면 폼이 열리고 이름 입력에 포커스가 가며 글자 수 안내가 있다', async () => {
    const user = userEvent.setup();
    await openSettings();

    await user.click(addButton());

    const name = screen.getByRole('textbox', { name: '이름' });
    expect(document.activeElement).toBe(name);
    expect(screen.getByText('0/80')).toBeTruthy();
    expect(screen.getByText('0/2000')).toBeTruthy();
    expect(name.getAttribute('aria-describedby')).toContain(screen.getByText('0/80').id);
    expect(screen.queryByRole('button', { name: '페르소나 추가' })).toBeNull();
  });

  it('입력하면 글자 수 안내가 갱신된다', async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.click(addButton());

    await user.type(screen.getByRole('textbox', { name: '이름' }), '예시');
    await user.type(screen.getByRole('textbox', { name: '설명' }), '설명입니다');

    expect(screen.getByText('2/80')).toBeTruthy();
    expect(screen.getByText('5/2000')).toBeTruthy();
  });

  it('저장하면 이름과 설명만 POST하고(isDefault 없음) 폼을 닫고 "저장했습니다"를 알리며 "페르소나 추가"로 포커스를 돌린다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings();
    await user.click(addButton());

    await user.type(screen.getByRole('textbox', { name: '이름' }), '  새 페르소나  ');
    await user.type(screen.getByRole('textbox', { name: '설명' }), '새 설명');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByRole('heading', { level: 4, name: '새 페르소나' })).toBeTruthy();
    const posts = api.mutations();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      method: 'POST',
      path: '/api/personas',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: { name: '새 페르소나', description: '새 설명' },
    });
    expect(posts[0]?.body).not.toHaveProperty('isDefault');
    expect(screen.queryByRole('textbox', { name: '이름' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('저장했습니다');
    expect(within(listItem('새 페르소나')).queryByText('기본')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(addButton());
    });
  });

  it('이름이 비어 있으면 요청 없이 필드 오류를 보여주고 이름에 포커스한다 (aria-invalid, aria-describedby)', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings();
    await user.click(addButton());

    await user.click(screen.getByRole('button', { name: '저장' }));

    const name = screen.getByRole('textbox', { name: '이름' });
    const error = screen.getByText('이름을 입력하세요.');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(name.getAttribute('aria-describedby')?.split(' ')[0]).toBe(error.id);
    expect(document.activeElement).toBe(name);
    expect(api.mutations()).toHaveLength(0);
    // 폼은 그대로 열려 있다
    expect(screen.getByRole('button', { name: '저장' })).toBeTruthy();
  });

  it('공백뿐인 이름도 같은 오류이고, 고치면 오류 표시가 사라진다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings();
    await user.click(addButton());
    await user.type(screen.getByRole('textbox', { name: '이름' }), '   ');

    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByText('이름을 입력하세요.')).toBeTruthy();

    await user.type(screen.getByRole('textbox', { name: '이름' }), '예시');
    await user.click(screen.getByRole('button', { name: '저장' }));

    await screen.findByRole('heading', { level: 4, name: '예시' });
    expect(api.mutations()).toHaveLength(1);
  });

  it('이름이 81자면 "이름은 80자 이하로 입력하세요."이고 80자는 저장된다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings();
    await user.click(addButton());
    const name = screen.getByRole('textbox', { name: '이름' });

    fireEvent.change(name, { target: { value: 'a'.repeat(81) } });
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByText('이름은 80자 이하로 입력하세요.')).toBeTruthy();
    expect(screen.getByText('81/80')).toBeTruthy();
    expect(api.mutations()).toHaveLength(0);

    fireEvent.change(name, { target: { value: 'a'.repeat(80) } });
    await user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByRole('heading', { level: 4, name: 'a'.repeat(80) });
    expect(api.mutations()).toHaveLength(1);
  });

  it('설명이 2001자면 설명 필드 오류를 보여주고 설명에 포커스한다 (이름이 유효할 때)', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings();
    await user.click(addButton());
    await user.type(screen.getByRole('textbox', { name: '이름' }), '예시');
    const description = screen.getByRole('textbox', { name: '설명' });

    fireEvent.change(description, { target: { value: 'b'.repeat(2001) } });
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(screen.getByText('설명은 2000자 이하로 입력하세요.')).toBeTruthy();
    expect(description.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(description);
    expect(screen.getByRole('textbox', { name: '이름' }).getAttribute('aria-invalid')).toBeNull();
    expect(api.mutations()).toHaveLength(0);
  });

  it('이름과 설명이 모두 틀리면 첫 번째 잘못된 필드(이름)에 포커스한다', async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.click(addButton());
    fireEvent.change(screen.getByRole('textbox', { name: '설명' }), { target: { value: 'b'.repeat(2001) } });

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '이름' }));
    expect(screen.getByText('이름을 입력하세요.')).toBeTruthy();
    expect(screen.getByText('설명은 2000자 이하로 입력하세요.')).toBeTruthy();
  });

  it('서버가 VALIDATION_FAILED(details.path=name)로 거절하면 이름 필드 오류로 보여준다', async () => {
    const user = userEvent.setup();
    stubPersonaApi([], {
      intercept: (request) =>
        request.method === 'POST' ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: 'name', message: '서버가 거절한 이름' }]) : undefined,
    });
    await renderAppAt('/settings');
    await screen.findByText('아직 페르소나가 없습니다');
    await user.click(addButton());
    await user.type(screen.getByRole('textbox', { name: '이름' }), '예시');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText('서버가 거절한 이름')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '이름' }).getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('서버가 알 수 없는 오류(500)를 주면 폼 수준 role=alert 문구를 보여주고 폼은 열려 있다', async () => {
    const user = userEvent.setup();
    stubPersonaApi([], { intercept: (request) => (request.method === 'POST' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) });
    await renderAppAt('/settings');
    await screen.findByText('아직 페르소나가 없습니다');
    await user.click(addButton());
    await user.type(screen.getByRole('textbox', { name: '이름' }), '예시');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect((await screen.findByRole('alert')).textContent).toBe('저장하지 못했습니다. 잠시 후 다시 시도하세요.');
    expect(asInput(screen.getByRole('textbox', { name: '이름' })).value).toBe('예시');
  });

  it('네트워크 오류도 같은 폼 수준 문구이고 다시 저장할 수 있다', async () => {
    const user = userEvent.setup();
    let offline = true;
    stubPersonaApi([], { intercept: (request) => (offline && request.method === 'POST' ? Promise.reject(new TypeError('Failed to fetch')) : undefined) });
    await renderAppAt('/settings');
    await screen.findByText('아직 페르소나가 없습니다');
    await user.click(addButton());
    await user.type(screen.getByRole('textbox', { name: '이름' }), '예시');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByRole('alert');

    offline = false;
    await user.click(screen.getByRole('button', { name: '저장' }));

    await screen.findByRole('heading', { level: 4, name: '예시' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('저장 중에는 버튼이 "저장 중…"(비활성, aria-busy)이고 연속 제출해도 요청은 한 번이다', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const api = stubPersonaApi([], { intercept: (request) => (request.method === 'POST' ? pending.promise : undefined) });
    await renderAppAt('/settings');
    await screen.findByText('아직 페르소나가 없습니다');
    await user.click(addButton());
    await user.type(screen.getByRole('textbox', { name: '이름' }), '예시{Enter}{Enter}');

    const saving = await screen.findByRole('button', { name: '저장 중…' });
    expect(asButton(saving).disabled).toBe(true);
    expect(saving.getAttribute('aria-busy')).toBe('true');
    fireEvent.submit(saving.closest('form') ?? saving);
    expect(api.mutations()).toHaveLength(1);

    const created = makePersona({ name: '예시' });
    api.state.push(created);
    pending.resolve(jsonResponse(created, 201));
    await screen.findByRole('heading', { level: 4, name: '예시' });
    expect(api.mutations()).toHaveLength(1);
  });

  it('취소하면 요청 없이 폼이 닫히고 "페르소나 추가"로 포커스가 돌아간다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings();
    await user.click(addButton());
    await user.type(screen.getByRole('textbox', { name: '이름' }), '버려질 입력');

    await user.click(screen.getByRole('button', { name: '취소' }));

    expect(screen.queryByRole('textbox', { name: '이름' })).toBeNull();
    expect(api.mutations()).toHaveLength(0);
    await waitFor(() => {
      expect(document.activeElement).toBe(addButton());
    });
    expect(screen.getByText('아직 페르소나가 없습니다')).toBeTruthy();
  });
});

describe('수정 (AC2.3)', () => {
  it('"수정"을 누르면 그 자리에서 현재 값이 채워진 폼이 열리고 이름에 포커스한다', async () => {
    const user = userEvent.setup();
    await openSettings({ name: '이전 이름', description: '이전 설명' });

    await user.click(screen.getByRole('button', { name: '이전 이름 수정' }));

    const name = screen.getByRole('textbox', { name: '이름' });
    expect(asInput(name).value).toBe('이전 이름');
    expect(asInput(screen.getByRole('textbox', { name: '설명' })).value).toBe('이전 설명');
    expect(document.activeElement).toBe(name);
    expect(screen.queryByRole('heading', { level: 4, name: '이전 이름' })).toBeNull();
  });

  it('바뀐 항목만 PATCH하고 목록을 갱신하며 "수정" 버튼으로 포커스를 돌린다', async () => {
    const user = userEvent.setup();
    const { api, personas } = await openSettings({ name: '이전 이름', description: '그대로' });
    await user.click(screen.getByRole('button', { name: '이전 이름 수정' }));

    const name = screen.getByRole('textbox', { name: '이름' });
    await user.clear(name);
    await user.type(name, '새 이름');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByRole('heading', { level: 4, name: '새 이름' })).toBeTruthy();
    const patches = api.mutations();
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({
      method: 'PATCH',
      path: `/api/personas/${personas[0]?.id ?? ''}`,
      headers: { 'content-type': 'application/json' },
      body: { name: '새 이름' },
    });
    expect(screen.getByRole('status').textContent).toBe('저장했습니다');
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '새 이름 수정' }));
    });
  });

  it('아무것도 바꾸지 않고 저장하면 요청 없이 "변경할 항목이 없습니다."를 보여준다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings({ name: '예시', description: '설명' });
    await user.click(screen.getByRole('button', { name: '예시 수정' }));

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(screen.getByRole('alert').textContent).toBe('변경할 항목이 없습니다.');
    expect(api.mutations()).toHaveLength(0);
  });

  it('설명을 비우면 description: ""만 보낸다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings({ name: '예시', description: '지울 설명' });
    await user.click(screen.getByRole('button', { name: '예시 수정' }));

    await user.clear(screen.getByRole('textbox', { name: '설명' }));
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => {
      expect(screen.queryByRole('textbox', { name: '설명' })).toBeNull();
    });
    expect(api.mutations()[0]?.body).toEqual({ description: '' });
  });

  it('이름을 비우면 요청 없이 필드 오류다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings({ name: '예시' });
    await user.click(screen.getByRole('button', { name: '예시 수정' }));

    await user.clear(screen.getByRole('textbox', { name: '이름' }));
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(screen.getByText('이름을 입력하세요.')).toBeTruthy();
    expect(api.mutations()).toHaveLength(0);
  });

  it('취소하면 요청 없이 원래 이름의 "수정" 버튼으로 포커스가 돌아간다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings({ name: '예시' });
    await user.click(screen.getByRole('button', { name: '예시 수정' }));

    await user.click(screen.getByRole('button', { name: '취소' }));

    expect(api.mutations()).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 4, name: '예시' })).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '예시 수정' }));
    });
  });

  it('서버가 404(다른 곳에서 이미 삭제)로 응답하면 폼 수준 오류를 보여준다', async () => {
    const user = userEvent.setup();
    stubPersonaApi([makePersona({ name: '예시' })], {
      intercept: (request) => (request.method === 'PATCH' ? apiErrorResponse(404, 'NOT_FOUND', 'Persona not found') : undefined),
    });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });
    await user.click(screen.getByRole('button', { name: '예시 수정' }));
    await user.type(screen.getByRole('textbox', { name: '이름' }), '2');

    await user.click(screen.getByRole('button', { name: '저장' }));

    expect((await screen.findByRole('alert')).textContent).toBe('저장하지 못했습니다. 잠시 후 다시 시도하세요.');
  });
});

describe('기본 페르소나 지정/해제 (AC2.4)', () => {
  it('"기본으로 설정"은 {isDefault:true}만 보내고 배지와 버튼 문구가 바뀌며 이전 기본은 해제된다', async () => {
    const user = userEvent.setup();
    const { api, personas } = await openSettings({ name: '예시 A', isDefault: true }, { name: '예시 B' });

    await user.click(screen.getByRole('button', { name: '예시 B 기본으로 설정' }));

    expect(await screen.findByRole('button', { name: '예시 B 기본 해제' })).toBeTruthy();
    expect(api.mutations()[0]).toMatchObject({ method: 'PATCH', path: `/api/personas/${personas[1]?.id ?? ''}`, body: { isDefault: true } });
    expect(within(listItem('예시 B')).getByText('기본')).toBeTruthy();
    expect(within(listItem('예시 A')).queryByText('기본')).toBeNull();
    expect(screen.getByRole('button', { name: '예시 A 기본으로 설정' })).toBeTruthy();
    expect(screen.getAllByText('기본')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toBe('저장했습니다');
  });

  it('"기본 해제"는 {isDefault:false}를 보내고 기본이 하나도 없는 상태가 된다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings({ name: '예시', isDefault: true });

    await user.click(screen.getByRole('button', { name: '예시 기본 해제' }));

    expect(await screen.findByRole('button', { name: '예시 기본으로 설정' })).toBeTruthy();
    expect(api.mutations()[0]?.body).toEqual({ isDefault: false });
    expect(screen.queryByText('기본')).toBeNull();
  });

  it('실패하면 항목 안에 role=alert 문구를 보여주고 상태는 그대로다', async () => {
    const user = userEvent.setup();
    stubPersonaApi([makePersona({ name: '예시', isDefault: false })], {
      intercept: (request) => (request.method === 'PATCH' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });

    await user.click(screen.getByRole('button', { name: '예시 기본으로 설정' }));

    expect((await screen.findByRole('alert')).textContent).toBe('저장하지 못했습니다. 잠시 후 다시 시도하세요.');
    expect(screen.getByRole('button', { name: '예시 기본으로 설정' })).toBeTruthy();
    expect(screen.queryByText('기본')).toBeNull();
  });

  it('요청 중에는 그 버튼이 aria-disabled="true", aria-busy="true"이고 disabled는 아니다 (포커스를 잃지 않게)', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const api = stubPersonaApi([makePersona({ name: '예시' })], { intercept: (request) => (request.method === 'PATCH' ? pending.promise : undefined) });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });
    const idle = asButton(screen.getByRole('button', { name: '예시 기본으로 설정' }));
    expect(idle.hasAttribute('aria-disabled')).toBe(false);
    expect(idle.getAttribute('aria-busy')).toBe('false');

    await user.click(idle);

    await waitFor(() => {
      const busy = asButton(screen.getByRole('button', { name: '예시 기본으로 설정' }));
      expect(busy.getAttribute('aria-disabled')).toBe('true');
      expect(busy.getAttribute('aria-busy')).toBe('true');
      expect(busy.disabled).toBe(false);
    });
    const updated = { ...(api.state[0] ?? makePersona()), isDefault: true };
    api.state[0] = updated;
    pending.resolve(jsonResponse(updated));
    await screen.findByRole('button', { name: '예시 기본 해제' });
  });

  it('요청 중 같은 버튼을 다시 눌러도 PATCH는 한 번만 보낸다', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const api = stubPersonaApi([makePersona({ name: '예시' })], { intercept: (request) => (request.method === 'PATCH' ? pending.promise : undefined) });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });
    const button = screen.getByRole('button', { name: '예시 기본으로 설정' });

    await user.click(button);
    await waitFor(() => {
      expect(button.getAttribute('aria-disabled')).toBe('true');
    });
    await user.click(button);
    await user.keyboard('{Enter}');
    await user.keyboard(' ');

    expect(api.mutations()).toHaveLength(1);
    const updated = { ...(api.state[0] ?? makePersona()), isDefault: true };
    api.state[0] = updated;
    pending.resolve(jsonResponse(updated));
    await screen.findByRole('button', { name: '예시 기본 해제' });
    expect(api.mutations()).toHaveLength(1);
  });

  it('누른 토글 버튼은 요청 중과 완료 뒤에도 포커스를 유지하고 새 라벨을 갖는다 (이전 기본이 있던 B 지정 포함)', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const api = stubPersonaApi([makePersona({ name: '예시 A', isDefault: true }), makePersona({ name: '예시 B' })], {
      intercept: (request) => (request.method === 'PATCH' ? pending.promise : undefined),
    });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });
    const target = api.state[1];

    await user.click(screen.getByRole('button', { name: '예시 B 기본으로 설정' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '예시 B 기본으로 설정' }).getAttribute('aria-busy')).toBe('true');
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '예시 B 기본으로 설정' }));

    api.state[0] = { ...makePersona({ name: '예시 A' }), id: api.state[0]?.id ?? makePersona().id, isDefault: false };
    api.state[1] = { ...(target ?? makePersona()), isDefault: true };
    pending.resolve(jsonResponse(api.state[1]));

    const pressed = await screen.findByRole('button', { name: '예시 B 기본 해제' });
    expect(document.activeElement).toBe(pressed);
    expect(screen.getByRole('button', { name: '예시 A 기본으로 설정' })).toBeTruthy();
    expect(screen.getAllByText('기본')).toHaveLength(1);
  });

  it('기본 해제(B)도 눌린 버튼에 포커스가 남는다', async () => {
    const user = userEvent.setup();
    await openSettings({ name: '예시', isDefault: true });

    await user.click(screen.getByRole('button', { name: '예시 기본 해제' }));

    const pressed = await screen.findByRole('button', { name: '예시 기본으로 설정' });
    expect(document.activeElement).toBe(pressed);
  });
});

describe('입력 시 필드 오류 해제', () => {
  it('이름을 입력하면 이름 오류 문구, aria-invalid, aria-describedby의 오류 id가 사라지고 설명 오류는 남는다', async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.click(addButton());
    fireEvent.change(screen.getByRole('textbox', { name: '설명' }), { target: { value: 'b'.repeat(2001) } });
    await user.click(screen.getByRole('button', { name: '저장' }));
    const name = screen.getByRole('textbox', { name: '이름' });
    const nameErrorId = screen.getByText('이름을 입력하세요.').id;
    expect(name.getAttribute('aria-describedby')).toContain(nameErrorId);

    await user.type(name, '예');

    expect(screen.queryByText('이름을 입력하세요.')).toBeNull();
    expect(name.hasAttribute('aria-invalid')).toBe(false);
    expect(name.getAttribute('aria-describedby')).not.toContain(nameErrorId);
    expect(screen.getByText('설명은 2000자 이하로 입력하세요.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '설명' }).getAttribute('aria-invalid')).toBe('true');
  });

  it('설명을 입력하면 설명 오류만 사라지고 이름 오류는 남는다', async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.click(addButton());
    const description = screen.getByRole('textbox', { name: '설명' });
    fireEvent.change(description, { target: { value: 'b'.repeat(2001) } });
    await user.click(screen.getByRole('button', { name: '저장' }));
    const descriptionErrorId = screen.getByText('설명은 2000자 이하로 입력하세요.').id;

    fireEvent.change(description, { target: { value: 'b'.repeat(10) } });

    expect(screen.queryByText('설명은 2000자 이하로 입력하세요.')).toBeNull();
    expect(description.hasAttribute('aria-invalid')).toBe(false);
    expect(description.getAttribute('aria-describedby')).not.toContain(descriptionErrorId);
    expect(screen.getByText('이름을 입력하세요.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '이름' }).getAttribute('aria-invalid')).toBe('true');
  });

  it('폼 수준 오류(role=alert)는 입력해도 다음 제출까지 남는다', async () => {
    const user = userEvent.setup();
    stubPersonaApi([], { intercept: (request) => (request.method === 'POST' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) });
    await renderAppAt('/settings');
    await screen.findByText('아직 페르소나가 없습니다');
    await user.click(addButton());
    await user.type(screen.getByRole('textbox', { name: '이름' }), '예시');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByRole('alert');

    await user.type(screen.getByRole('textbox', { name: '이름' }), '2');
    fireEvent.change(screen.getByRole('textbox', { name: '설명' }), { target: { value: '설명' } });

    expect(screen.getByRole('alert').textContent).toBe('저장하지 못했습니다. 잠시 후 다시 시도하세요.');
  });

  it('서버가 돌려준 이름 오류도 이름을 입력하면 사라진다', async () => {
    const user = userEvent.setup();
    stubPersonaApi([], {
      intercept: (request) =>
        request.method === 'POST' ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: 'name', message: '서버가 거절한 이름' }]) : undefined,
    });
    await renderAppAt('/settings');
    await screen.findByText('아직 페르소나가 없습니다');
    await user.click(addButton());
    await user.type(screen.getByRole('textbox', { name: '이름' }), '예시');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByText('서버가 거절한 이름');

    await user.type(screen.getByRole('textbox', { name: '이름' }), '2');

    expect(screen.queryByText('서버가 거절한 이름')).toBeNull();
  });
});

describe('상태 안내(role=status) 비우기', () => {
  async function savedOnce() {
    const user = userEvent.setup();
    await openSettings({ name: '예시 A', isDefault: true }, { name: '예시 B' });
    await user.click(screen.getByRole('button', { name: '예시 B 기본으로 설정' }));
    await screen.findByRole('button', { name: '예시 B 기본 해제' });
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('저장했습니다');
    });
    return user;
  }

  it('"페르소나 추가"로 폼을 열면 비워진다', async () => {
    const user = await savedOnce();

    await user.click(addButton());

    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('항목의 "수정"을 누르면 비워진다', async () => {
    const user = await savedOnce();

    await user.click(screen.getByRole('button', { name: '예시 A 수정' }));

    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('기본 토글을 시작하면 비워진다 (요청 중)', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    let hold = false;
    stubPersonaApi([makePersona({ name: '예시 A', isDefault: true }), makePersona({ name: '예시 B' })], {
      intercept: (request) => (hold && request.method === 'PATCH' ? pending.promise : undefined),
    });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });
    await user.click(screen.getByRole('button', { name: '예시 B 기본으로 설정' }));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('저장했습니다');
    });
    hold = true;

    await user.click(screen.getByRole('button', { name: '예시 A 기본으로 설정' }));

    expect(screen.getByRole('status').textContent).toBe('');
    pending.resolve(jsonResponse(makePersona({ name: '예시 A', isDefault: true })));
  });

  it('삭제 대화상자를 열면 비워진다', async () => {
    const user = await savedOnce();

    await user.click(screen.getByRole('button', { name: '예시 A 삭제' }));

    expect(screen.getByRole('status').textContent).toBe('');
  });
});

describe('삭제 (AC2.5)', () => {
  it('확인 대화상자를 열고 이름과 영향받는 대화 수를 보여주며 "취소"에 포커스한다', async () => {
    const user = userEvent.setup();
    await openSettings({ name: '삭제 예시', sessionCount: 3 });

    await user.click(screen.getByRole('button', { name: '삭제 예시 삭제' }));

    const dialog = screen.getByRole('dialog', { name: '페르소나 삭제' });
    expect(within(dialog).getByRole('heading', { level: 2, name: '페르소나 삭제' })).toBeTruthy();
    expect(within(dialog).getByText('‘삭제 예시’ 페르소나를 삭제할까요?')).toBeTruthy();
    expect(within(dialog).getByText('이 페르소나를 쓰는 대화 3개는 페르소나 없이 계속됩니다')).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '취소' }));
    expect(dialog.getAttribute('aria-describedby')).not.toBeNull();
  });

  it('대화가 없으면 "이 페르소나를 쓰는 대화는 없습니다."를 보여준다', async () => {
    const user = userEvent.setup();
    await openSettings({ name: '삭제 예시', sessionCount: 0 });

    await user.click(screen.getByRole('button', { name: '삭제 예시 삭제' }));

    const dialog = screen.getByRole('dialog', { name: '페르소나 삭제' });
    expect(within(dialog).getByText('이 페르소나를 쓰는 대화는 없습니다.')).toBeTruthy();
  });

  it('열기 전에는 대화상자가 없다 (접근성 트리에 없음)', async () => {
    await openSettings({ name: '삭제 예시' });

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('"취소"를 누르면 요청 없이 닫히고 "삭제" 버튼으로 포커스가 돌아간다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings({ name: '삭제 예시' });
    await user.click(screen.getByRole('button', { name: '삭제 예시 삭제' }));

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.mutations()).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 4, name: '삭제 예시' })).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '삭제 예시 삭제' }));
    });
  });

  it('Esc(cancel 이벤트)로 닫으면 요청 없이 닫히고 포커스가 돌아간다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings({ name: '삭제 예시' });
    await user.click(screen.getByRole('button', { name: '삭제 예시 삭제' }));

    expect(fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))).toBe(false);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.mutations()).toHaveLength(0);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '삭제 예시 삭제' }));
    });
  });

  it('"삭제"를 누르면 본문과 Content-Type 없이 DELETE하고, 목록에서 빠지며, "삭제했습니다"를 알리고, 남은 목록의 "페르소나 추가"로 포커스한다', async () => {
    const user = userEvent.setup();
    const { api, personas } = await openSettings({ name: '삭제 예시', sessionCount: 2 }, { name: '남는 예시' });
    await user.click(screen.getByRole('button', { name: '삭제 예시 삭제' }));

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    await waitFor(() => {
      expect(screen.queryByRole('heading', { level: 4, name: '삭제 예시' })).toBeNull();
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    const [request] = api.mutations();
    expect(request).toMatchObject({ method: 'DELETE', path: `/api/personas/${personas[0]?.id ?? ''}` });
    expect(request?.body).toBeUndefined();
    expect(request?.headers).not.toHaveProperty('content-type');
    expect(screen.getByRole('status').textContent).toBe('삭제했습니다');
    expect(screen.getByRole('heading', { level: 4, name: '남는 예시' })).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(addButton());
    });
  });

  it('마지막 페르소나를 삭제하면 빈 상태가 되고 그 안의 "페르소나 추가"로 포커스한다', async () => {
    const user = userEvent.setup();
    await openSettings({ name: '마지막' });
    await user.click(screen.getByRole('button', { name: '마지막 삭제' }));

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('아직 페르소나가 없습니다')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(addButton());
    });
  });

  it('삭제 요청 중에는 두 버튼이 aria-disabled(disabled 아님)이고 반복 클릭과 Esc로 닫히지 않으며 포커스가 눌렀던 버튼에 남는다', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const api = stubPersonaApi([makePersona({ name: '삭제 예시' })], { intercept: (request) => (request.method === 'DELETE' ? pending.promise : undefined) });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });
    await user.click(screen.getByRole('button', { name: '삭제 예시 삭제' }));
    const dialog = screen.getByRole('dialog');
    const confirm = asButton(within(dialog).getByRole('button', { name: '삭제' }));
    const cancel = asButton(within(dialog).getByRole('button', { name: '취소' }));

    await user.click(confirm);

    await waitFor(() => {
      expect(confirm.getAttribute('aria-disabled')).toBe('true');
    });
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    expect(confirm.disabled).toBe(false);
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    expect(cancel.hasAttribute('aria-busy')).toBe(false);
    expect(cancel.disabled).toBe(false);
    expect(document.activeElement).toBe(confirm);

    // 반복 클릭(확인/취소)은 추가 요청이나 닫힘을 만들지 않는다
    await user.click(cancel);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(document.activeElement).toBe(cancel);
    await user.click(confirm);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(document.activeElement).toBe(confirm);
    expect(api.mutations().filter((request) => request.method === 'DELETE')).toHaveLength(1);
    // 요청 중 Esc는 기본 동작(닫힘)만 막고 닫지 않는다
    expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
    expect(screen.getByRole('dialog')).toBe(dialog);

    pending.resolve(new Response(null, { status: 204 }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.mutations().filter((request) => request.method === 'DELETE')).toHaveLength(1);
  });

  it('서버 오류(500)면 대화상자가 열린 채 role=alert 문구를 보여주고 다시 시도할 수 있다', async () => {
    const user = userEvent.setup();
    let failing = true;
    const api = stubPersonaApi([makePersona({ name: '삭제 예시' })], {
      intercept: (request) => (failing && request.method === 'DELETE' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });
    await user.click(screen.getByRole('button', { name: '삭제 예시 삭제' }));

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    const alert = await within(screen.getByRole('dialog')).findByRole('alert');
    expect(alert.textContent).toBe('삭제하지 못했습니다. 잠시 후 다시 시도하세요.');
    const retry = asButton(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
    // 오류가 보인 뒤에도 눌렀던 버튼이 포커스를 유지하고, 요청이 끝났으므로 aria-disabled/aria-busy는 사라진다
    expect(document.activeElement).toBe(retry);
    expect(retry.hasAttribute('aria-disabled')).toBe(false);
    expect(retry.getAttribute('aria-busy')).toBe('false');
    expect(retry.disabled).toBe(false);

    failing = false;
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(api.mutations().filter((request) => request.method === 'DELETE')).toHaveLength(2);
    expect(await screen.findByText('아직 페르소나가 없습니다')).toBeTruthy();
  });

  it('요청 중 브라우저가 대화상자를 강제로 닫아도(close 이벤트) 다시 열려 있고, 이후 500 오류가 대화상자 안에 보인다', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const api = stubPersonaApi([makePersona({ name: '삭제 예시' }), makePersona({ name: '다른 예시' })], {
      intercept: (request) => (request.method === 'DELETE' ? pending.promise : undefined),
    });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });
    await user.click(screen.getByRole('button', { name: '삭제 예시 삭제' }));
    const dialog = screen.getByRole('dialog', { name: '페르소나 삭제' });
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    const confirm = asButton(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => {
      expect(confirm.getAttribute('aria-disabled')).toBe('true');
    });
    expect(confirm.disabled).toBe(false);
    expect(document.activeElement).toBe(confirm);

    // 강제 닫기를 흉내 낸다: polyfill의 close()는 open을 지우고 close 이벤트를 보낸다
    expect(dialog instanceof HTMLDialogElement).toBe(true);
    act(() => {
      if (dialog instanceof HTMLDialogElement) {
        dialog.close();
      }
    });

    // 부모가 닫기를 무시(요청 중)하므로 대화상자는 다시 열린 상태여야 한다
    await waitFor(() => {
      expect(dialog.hasAttribute('open')).toBe(true);
    });
    expect(screen.getByRole('dialog', { name: '페르소나 삭제' })).toBe(dialog);
    expect(within(dialog).getByText('‘삭제 예시’ 페르소나를 삭제할까요?')).toBeTruthy();
    expect(asButton(within(dialog).getByRole('button', { name: '삭제' })).getAttribute('aria-disabled')).toBe('true');
    expect(asButton(within(dialog).getByRole('button', { name: '삭제' })).disabled).toBe(false);
    expect(api.mutations().filter((request) => request.method === 'DELETE')).toHaveLength(1);

    // 요청이 실패하면 열린 대화상자 안에 오류가 보인다
    pending.resolve(apiErrorResponse(500, 'INTERNAL', 'Internal server error'));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe('삭제하지 못했습니다. 잠시 후 다시 시도하세요.');
    expect(dialog.hasAttribute('open')).toBe(true);
    const cancelAfterError = asButton(within(dialog).getByRole('button', { name: '취소' }));
    expect(cancelAfterError.disabled).toBe(false);
    expect(cancelAfterError.hasAttribute('aria-disabled')).toBe(false);
    // 강제 닫기 뒤 다시 열 때 초기 포커스("취소")를 두는 동작은 그대로이고, 오류 alert이 렌더되어도 포커스는 옮겨지지 않는다
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '취소' }));

    // 취소는 정상 동작하고 포커스가 처음 연 트리거로 돌아간다
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '삭제 예시 삭제' }));
    });

    // 이후 다른 페르소나의 "삭제"도 대화상자를 다시 연다
    await user.click(screen.getByRole('button', { name: '다른 예시 삭제' }));
    const reopened = screen.getByRole('dialog', { name: '페르소나 삭제' });
    expect(within(reopened).getByText('‘다른 예시’ 페르소나를 삭제할까요?')).toBeTruthy();
    expect(within(reopened).queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(within(reopened).getByRole('button', { name: '취소' }));
  });

  it('요청 중이 아닐 때 브라우저가 대화상자를 닫으면(close 이벤트) 부모가 닫고 포커스가 트리거로 돌아간다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings({ name: '삭제 예시' });
    await user.click(screen.getByRole('button', { name: '삭제 예시 삭제' }));
    const dialog = screen.getByRole('dialog', { name: '페르소나 삭제' });

    act(() => {
      if (dialog instanceof HTMLDialogElement) {
        dialog.close();
      }
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // 다시 열리지 않고 요청도 없다
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(api.mutations()).toHaveLength(0);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '삭제 예시 삭제' }));
    });
  });

  it('이미 삭제된 경우(404)는 대화상자를 닫고 "이미 삭제된 페르소나입니다"를 알리며 목록을 다시 불러온다', async () => {
    const user = userEvent.setup();
    const gone = makePersona({ name: '이미 없는 예시' });
    const api = stubPersonaApi([gone], {
      intercept: (request) => {
        if (request.method !== 'DELETE') {
          return undefined;
        }
        // 다른 곳에서 먼저 지운 상황: 서버 상태에서 제거하고 404를 돌려준다
        api.state.splice(0, api.state.length);
        return apiErrorResponse(404, 'NOT_FOUND', 'Persona not found');
      },
    });
    await renderAppAt('/settings');
    await screen.findAllByRole('heading', { level: 4 });
    await user.click(screen.getByRole('button', { name: '이미 없는 예시 삭제' }));

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByRole('status').textContent).toBe('이미 삭제된 페르소나입니다');
    expect(await screen.findByText('아직 페르소나가 없습니다')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(addButton());
    });
  });
});

describe('키보드만으로 조작 (AC2.6)', () => {
  it('Tab 순서(이름 → 설명 → 저장 → 취소)로 이동하고 Enter로 저장한다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings();
    addButton().focus();

    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '이름' }));
    await user.keyboard('키보드 예시');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '설명' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '저장' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '취소' }));
    await user.tab({ shift: true });
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('heading', { level: 4, name: '키보드 예시' })).toBeTruthy();
    expect(api.mutations()).toHaveLength(1);
  });

  it('항목의 버튼(수정, 기본으로 설정, 삭제)을 Tab으로 차례로 닫고 Space로 기본 지정, Enter로 삭제 대화상자를 연다', async () => {
    const user = userEvent.setup();
    const { api } = await openSettings({ name: '예시' });
    screen.getByRole('button', { name: '예시 수정' }).focus();

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '예시 기본으로 설정' }));
    await user.keyboard(' ');
    expect(await screen.findByRole('button', { name: '예시 기본 해제' })).toBeTruthy();
    expect(api.mutations()[0]?.body).toEqual({ isDefault: true });

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '예시 삭제' }));
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: '페르소나 삭제' })).toBeTruthy();
    expect(document.activeElement).toBe(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
    await user.tab();
    expect(document.activeElement).toBe(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
  });
});

function asInput(element: HTMLElement): HTMLInputElement | HTMLTextAreaElement {
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
    throw new Error('element is not an input');
  }
  return element;
}
