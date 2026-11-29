import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { healthResponse, jsonResponse, renderAppAt, respondWith, stubAppApi, stubFetch, stubPersonaApi } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 앱 셸(헤더, 주요 메뉴, 테마 토글)과 /status 화면 통합

function mainMenu(): HTMLElement {
  return screen.getByRole('navigation', { name: '주요 메뉴' });
}

describe('App (/status)', () => {
  beforeEach(() => {
    resetThemeEnvironment();
    installMatchMedia(false);
  });

  it('헤더(제목, 주요 메뉴, 테마 토글)와 상태 페이지를 함께 보여준다', async () => {
    stubFetch(respondWith(healthResponse()));

    await renderAppAt('/status');

    expect(screen.getByRole('heading', { level: 1, name: '로컬 캐릭터 채팅' })).toBeTruthy();
    expect(screen.getByRole('group', { name: '테마' })).toBeTruthy();
    expect(mainMenu()).toBeTruthy();
    expect(await screen.findByText('필수 구성 요소')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '시스템 상태' })).toBeTruthy();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('API가 꺼져 있어도 헤더와 오류 안내가 보인다 (빈 화면 아님)', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    await renderAppAt('/status');

    expect(screen.getByRole('heading', { level: 1, name: '로컬 캐릭터 채팅' })).toBeTruthy();
    expect(await screen.findByText('API에 연결할 수 없습니다')).toBeTruthy();
    expect(screen.getByRole('button', { name: '새로고침' })).toBeTruthy();
  });

  it('응답 형식이 다르면 헤더를 유지한 채 형식 오류 안내를 보여준다', async () => {
    stubFetch(respondWith({ status: 'ok', unexpected: true }));

    await renderAppAt('/status');

    expect(screen.getByRole('heading', { level: 1, name: '로컬 캐릭터 채팅' })).toBeTruthy();
    expect(await screen.findByText('응답 형식이 올바르지 않습니다')).toBeTruthy();
  });

  it('제목은 홈(/)으로 가는 링크이고, 주요 메뉴에 설정/상태 링크가 있다', async () => {
    stubFetch(respondWith(healthResponse()));

    await renderAppAt('/status');

    const title = within(screen.getByRole('heading', { level: 1 })).getByRole('link', { name: '로컬 캐릭터 채팅' });
    expect(title.getAttribute('href')).toBe('/');
    const menu = within(mainMenu());
    expect(menu.getByRole('link', { name: '설정' }).getAttribute('href')).toBe('/settings');
    expect(menu.getByRole('link', { name: '상태' }).getAttribute('href')).toBe('/status');
    expect(menu.getAllByRole('link')).toHaveLength(2);
  });

  it('현재 경로의 메뉴만 aria-current="page"를 갖는다', async () => {
    stubFetch(respondWith(healthResponse()));

    await renderAppAt('/status');

    const menu = within(mainMenu());
    expect(menu.getByRole('link', { name: '상태' }).getAttribute('aria-current')).toBe('page');
    expect(menu.getByRole('link', { name: '설정' }).getAttribute('aria-current')).toBeNull();
  });
});

describe('App 내비게이션', () => {
  beforeEach(() => {
    resetThemeEnvironment();
    installMatchMedia(false);
  });

  it('/settings에서는 설정 메뉴가 현재 페이지로 표시되고 페르소나 목록만 조회한다 (상태 API는 호출하지 않는다)', async () => {
    const api = stubPersonaApi();

    await renderAppAt('/settings');
    expect(await screen.findByText('아직 페르소나가 없습니다')).toBeTruthy();

    expect(screen.getByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    const menu = within(mainMenu());
    expect(menu.getByRole('link', { name: '설정' }).getAttribute('aria-current')).toBe('page');
    expect(menu.getByRole('link', { name: '상태' }).getAttribute('aria-current')).toBeNull();
    expect(api.requests.map((request) => `${request.method} ${request.path}`)).toEqual(['GET /api/personas']);
    expect(api.fetchMock.mock.calls.some(([url]) => url === '/api/health')).toBe(false);
  });

  it('메뉴 링크로 이동하면 화면과 aria-current가 바뀌고, 상태 화면에서만 상태 API를 호출한다', async () => {
    const user = userEvent.setup();
    const api = stubPersonaApi([], {
      intercept: (request) => (request.path === '/api/health' ? jsonResponse(healthResponse()) : undefined),
    });
    await renderAppAt('/settings');
    expect(await screen.findByText('아직 페르소나가 없습니다')).toBeTruthy();
    expect(api.requests.some((request) => request.path === '/api/health')).toBe(false);

    await user.click(within(mainMenu()).getByRole('link', { name: '상태' }));

    expect(await screen.findByText('필수 구성 요소')).toBeTruthy();
    expect(api.requests.some((request) => request.path === '/api/health')).toBe(true);
    expect(within(mainMenu()).getByRole('link', { name: '상태' }).getAttribute('aria-current')).toBe('page');
    expect(within(mainMenu()).getByRole('link', { name: '설정' }).getAttribute('aria-current')).toBeNull();

    await user.click(within(mainMenu()).getByRole('link', { name: '설정' }));

    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(screen.queryByText('필수 구성 요소')).toBeNull();
    expect(within(mainMenu()).getByRole('link', { name: '설정' }).getAttribute('aria-current')).toBe('page');
  });

  it('제목 링크를 누르면 홈으로 이동하고, 그때 캐릭터 목록과 최근 대화(limit 20)를 요청한다', async () => {
    const user = userEvent.setup();
    const api = stubAppApi();
    await renderAppAt('/settings');
    await screen.findByText('아직 페르소나가 없습니다');
    expect(api.requests.map((request) => `${request.method} ${request.path}`)).toEqual(['GET /api/personas']);

    await user.click(screen.getByRole('link', { name: '로컬 캐릭터 채팅' }));

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
    expect(await screen.findByText('아직 캐릭터가 없습니다')).toBeTruthy();
    expect(await screen.findByText('아직 대화가 없습니다.')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: '설정' })).toBeNull();
    expect(api.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      'GET /api/personas',
      'GET /api/sessions?limit=20',
      'GET /api/characters',
    ]);
  });

  it('홈에서는 어떤 메뉴도 현재 페이지로 표시되지 않고, 캐릭터 목록과 최근 대화만 요청한다 (상태/페르소나 API 호출 없음)', async () => {
    const api = stubAppApi();

    await renderAppAt('/');
    await screen.findByText('아직 캐릭터가 없습니다');
    await screen.findByText('아직 대화가 없습니다.');

    for (const link of within(mainMenu()).getAllByRole('link')) {
      expect(link.getAttribute('aria-current'), link.textContent).toBeNull();
    }
    expect(api.calls()).toEqual(['GET /api/sessions?limit=20', 'GET /api/characters']);
  });
});
