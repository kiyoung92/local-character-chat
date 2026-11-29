import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  apiErrorResponse,
  deferred,
  jsonResponse,
  makeCharacter,
  makeCharacterSummary,
  renderAppAt,
  stubAppApi,
} from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 홈 (D16, AC15): "캐릭터" 섹션(로딩, 오류+다시 시도, 빈 상태, 카드 그리드)과 "최근 대화" 섹션의 빈 상태.
// 홈은 캐릭터 목록 GET /api/characters 한 번과 최근 대화 GET /api/sessions?limit=20 한 번만 요청한다.

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

const LIST_CALL = 'GET /api/characters';
const SESSIONS_CALL = 'GET /api/sessions?limit=20';

describe('홈 화면 (/): 빈 상태', () => {
  it('"캐릭터" 섹션에 빈 상태 안내와 "캐릭터 만들기" CTA가 있다', async () => {
    stubAppApi();

    await renderAppAt('/');

    const section = await screen.findByRole('region', { name: '캐릭터' });
    expect(within(section).getByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
    expect(await within(section).findByText('아직 캐릭터가 없습니다')).toBeTruthy();
    expect(within(section).getByText('첫 캐릭터를 만들어 대화를 시작해 보세요.')).toBeTruthy();
    expect(within(section).getAllByRole('link', { name: '캐릭터 만들기' })).toHaveLength(1);
    expect(within(section).getByRole('link', { name: '캐릭터 만들기' }).getAttribute('href')).toBe('/characters/new');
    expect(within(section).queryByRole('list')).toBeNull();
  });

  it('"최근 대화" 섹션에 빈 상태 안내가 있다 (대화가 없으면 최근 대화 목록이 비어 있다)', async () => {
    stubAppApi();

    await renderAppAt('/');

    const section = screen.getByRole('region', { name: '최근 대화' });
    expect(within(section).getByRole('heading', { level: 2, name: '최근 대화' })).toBeTruthy();
    expect(await within(section).findByText('아직 대화가 없습니다.')).toBeTruthy();
  });

  it('두 섹션의 순서는 캐릭터, 최근 대화이다', async () => {
    stubAppApi();

    await renderAppAt('/');

    const names = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(names).toEqual(['캐릭터', '최근 대화']);
  });

  it('정확히 GET /api/sessions?limit=20 한 번과 GET /api/characters 한 번만 요청한다 (다른 요청 없음, 오류 표시 없음)', async () => {
    const api = stubAppApi();

    await renderAppAt('/');
    await screen.findByText('아직 캐릭터가 없습니다');
    await screen.findByText('아직 대화가 없습니다.');

    expect(api.calls()).toEqual([SESSIONS_CALL, LIST_CALL]);
    expect(api.requests.every((request) => request.headers['accept'] === 'application/json')).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('"캐릭터 만들기"를 누르면 /characters/new 화면으로 이동하고, 도착만으로는 요청하지 않는다', async () => {
    const user = userEvent.setup();
    const api = stubAppApi();
    const { router } = await renderAppAt('/');
    await screen.findByText('아직 캐릭터가 없습니다');
    await screen.findByText('아직 대화가 없습니다.');
    expect(api.calls()).toEqual([SESSIONS_CALL, LIST_CALL]);

    await user.click(screen.getByRole('link', { name: '캐릭터 만들기' }));

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터 만들기' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/characters/new');
    expect(api.calls()).toEqual([SESSIONS_CALL, LIST_CALL]);
  });
});

describe('홈 화면: 로딩과 오류 (AC15)', () => {
  it('목록을 불러오는 동안 "불러오는 중…"만 보여주고, 만들기 링크와 빈 상태는 아직 없다', async () => {
    const pending = deferred<Response>();
    stubAppApi([], { intercept: () => pending.promise });
    await renderAppAt('/');

    const charactersSection = screen.getByRole('region', { name: '캐릭터' });
    expect(within(charactersSection).getByText('불러오는 중…')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '캐릭터 만들기' })).toBeNull();
    expect(screen.queryByText('아직 캐릭터가 없습니다')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    pending.resolve(jsonResponse({ items: [] }));
    expect(await screen.findByText('아직 캐릭터가 없습니다')).toBeTruthy();
    expect(await screen.findByText('아직 대화가 없습니다.')).toBeTruthy();
    expect(screen.queryByText('불러오는 중…')).toBeNull();
  });

  it('조회가 실패하면 role=alert 오류와 "다시 시도"를 보여주고(빈 상태/만들기 링크 없음), 누르면 다시 불러온다', async () => {
    const user = userEvent.setup();
    const character = makeCharacter({ name: '불러온 캐릭터' });
    let failing = true;
    const api = stubAppApi([character], {
      intercept: () => (failing ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    await renderAppAt('/');

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('캐릭터 목록을 불러오지 못했습니다.')).toBeTruthy();
    expect(screen.queryByText('아직 캐릭터가 없습니다')).toBeNull();
    expect(screen.queryByRole('link', { name: '캐릭터 만들기' })).toBeNull();
    expect(api.calls()).toEqual([SESSIONS_CALL, LIST_CALL]);

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('link', { name: '불러온 캐릭터' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.calls()).toEqual([SESSIONS_CALL, LIST_CALL, LIST_CALL]);
  });

  it('네트워크 오류나 형식이 다른 응답도 같은 오류 안내이다', async () => {
    stubAppApi([], { intercept: () => jsonResponse({ items: [{ id: 'not-a-uuid' }] }) });

    await renderAppAt('/');

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('캐릭터 목록을 불러오지 못했습니다.')).toBeTruthy();
  });

  it('다시 시도를 누르면 오류 대신 로딩 표시로 바뀌고 요청은 하나만 보낸다', async () => {
    const user = userEvent.setup();
    const retry = deferred<Response>();
    let calls = 0;
    const api = stubAppApi([], {
      intercept: () => {
        calls += 1;
        return calls === 1 ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : retry.promise;
      },
    });
    await renderAppAt('/');

    await user.click(await screen.findByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('불러오는 중…')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.calls()).toEqual([SESSIONS_CALL, LIST_CALL, LIST_CALL]);
    retry.resolve(jsonResponse({ items: [] }));
    expect(await screen.findByText('아직 캐릭터가 없습니다')).toBeTruthy();
    expect(api.calls()).toEqual([SESSIONS_CALL, LIST_CALL, LIST_CALL]);
  });
});

describe('홈 화면: 캐릭터 그리드 (AC15)', () => {
  it('캐릭터마다 이름 링크(h3)와 설명 앞부분을 서버가 준 순서대로 보여주고, 만들기 링크는 하나뿐이다', async () => {
    const first = makeCharacter({ name: '예시 하나', updatedAt: '2026-03-01T00:00:00.000Z', currentVersion: { description: '첫 번째 설명입니다.' } });
    const second = makeCharacter({ name: '예시 둘', updatedAt: '2026-02-01T00:00:00.000Z', currentVersion: { description: '두 번째 설명입니다.' } });
    const api = stubAppApi([second, first]);

    await renderAppAt('/');

    const list = await screen.findByRole('list', { name: '캐릭터' });
    const items = within(list).getAllByRole('listitem');
    // 서버가 updated_at 내림차순으로 준 순서를 그대로 따른다
    expect(items.map((item) => within(item).getByRole('heading', { level: 3 }).textContent)).toEqual(['예시 하나', '예시 둘']);
    const link = within(items[0] ?? document.body).getByRole('link', { name: '예시 하나' });
    expect(link.getAttribute('href')).toBe(`/characters/${first.id}`);
    expect(within(items[1] ?? document.body).getByRole('link', { name: '예시 둘' }).getAttribute('href')).toBe(`/characters/${second.id}`);
    expect(within(items[0] ?? document.body).getByText('첫 번째 설명입니다.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: '캐릭터 만들기' })).toHaveLength(1);
    expect(screen.getByRole('link', { name: '캐릭터 만들기' }).getAttribute('href')).toBe('/characters/new');
    expect(screen.queryByText('아직 캐릭터가 없습니다')).toBeNull();
    expect(api.calls()).toEqual([SESSIONS_CALL, LIST_CALL]);
  });

  it('설명이 없으면 "설명이 없습니다." 자리표시자를 보여준다', async () => {
    stubAppApi([makeCharacter({ name: '설명 없는 예시' })]);

    await renderAppAt('/');

    const item = (await screen.findByRole('heading', { level: 3, name: '설명 없는 예시' })).closest('li');
    expect(item).not.toBeNull();
    expect(within(item ?? document.body).getByText('설명이 없습니다.')).toBeTruthy();
  });

  it('설명 미리보기는 앞 120자(코드 포인트 기준)만 보여주고 "…"을 붙인다', async () => {
    const preview = `${'가'.repeat(119)}😀나다라`;
    stubAppApi([], {
      intercept: (request) =>
        request.path === '/api/characters'
          ? jsonResponse({ items: [makeCharacterSummary({ name: '긴 설명 예시', descriptionPreview: preview })] })
          : undefined,
    });

    await renderAppAt('/');

    const item = (await screen.findByRole('heading', { level: 3, name: '긴 설명 예시' })).closest('li');
    expect(within(item ?? document.body).getByText(`${'가'.repeat(119)}😀…`)).toBeTruthy();
    expect(within(item ?? document.body).queryByText(/나다라/)).toBeNull();
  });

  it('120자 이하의 설명은 그대로 보여준다 (생략 표시 없음)', async () => {
    const preview = '가'.repeat(120);
    stubAppApi([makeCharacter({ name: '경계 예시', currentVersion: { description: preview } })]);

    await renderAppAt('/');

    const item = (await screen.findByRole('heading', { level: 3, name: '경계 예시' })).closest('li');
    expect(within(item ?? document.body).getByText(preview)).toBeTruthy();
  });

  it('이름과 설명은 HTML이 아니라 텍스트로만 그린다', async () => {
    stubAppApi([
      makeCharacter({ name: '<b>굵게</b> 이름', currentVersion: { description: '<img src="x" onerror="alert(1)"> 설명' } }),
    ]);

    const { container } = await renderAppAt('/');

    expect(await screen.findByRole('link', { name: '<b>굵게</b> 이름' })).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText('<img src="x" onerror="alert(1)"> 설명')).toBeTruthy();
  });

  it('그리드는 375px에서 1열, 768px 이상에서 2열이 되는 클래스이고, 긴 이름은 어디서든 줄바꿈한다 (AC25)', async () => {
    stubAppApi([makeCharacter({ name: '가'.repeat(80) })]);

    await renderAppAt('/');

    const list = await screen.findByRole('list', { name: '캐릭터' });
    expect(list.classList.contains('grid-cols-1')).toBe(true);
    expect(list.classList.contains('md:grid-cols-2')).toBe(true);
    const heading = within(list).getByRole('heading', { level: 3 });
    expect(heading.className).toContain('[overflow-wrap:anywhere]');
  });

  it('카드의 이름 링크를 누르면 상세 화면으로 이동한다', async () => {
    const user = userEvent.setup();
    const character = makeCharacter({ name: '이동 예시', currentVersion: { description: '상세에서 볼 설명' } });
    const api = stubAppApi([character]);
    const { router } = await renderAppAt('/');

    await user.click(await screen.findByRole('link', { name: '이동 예시' }));

    expect(await screen.findByRole('heading', { level: 2, name: '이동 예시' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/characters/${character.id}`);
    expect(api.calls()).toContain(`GET /api/characters/${character.id}`);
  });

  it('목록 안의 모든 링크와 제목은 접근 가능한 이름이 있다', async () => {
    stubAppApi([makeCharacter({ name: '이름 예시' }), makeCharacter({ name: '이름 예시 둘' })]);

    await renderAppAt('/');
    await screen.findByRole('list', { name: '캐릭터' });

    for (const link of screen.getAllByRole('link')) {
      expect((link.getAttribute('aria-label') ?? link.textContent).trim(), link.outerHTML).not.toBe('');
    }
  });
});
