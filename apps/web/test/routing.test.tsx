import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { renderAppAt, stubNoFetch } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 라우팅 계약 (AC1.4): 알 수 없는 경로나 UUID가 아닌 $id는 헤더를 유지한 채 404를 보여주고 API를 호출하지 않는다.
// 모든 ID는 예제 값이다.

const CHARACTER_ID = '123e4567-e89b-42d3-a456-426614174000';
const SESSION_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

describe('404: 일치하지 않는 경로', () => {
  const NOT_FOUND_PATHS: readonly string[] = [
    '/does-not-exist',
    '/characters',
    '/sessions',
    `/characters/${CHARACTER_ID}/unknown`,
    `/characters/${CHARACTER_ID}/edit/extra`,
    '/characters/not-a-uuid',
    '/characters/not-a-uuid/edit',
    '/characters/123',
    '/sessions/123',
    '/sessions/not-a-uuid',
    `/sessions/${CHARACTER_ID}/extra`,
    '/characters/not-a-uuid?tab=info',
    '/status/extra',
    '/settings/extra',
  ];

  for (const path of NOT_FOUND_PATHS) {
    it(`${path}: 한국어 404, 홈 링크, 유지되는 헤더, API 호출 없음`, async () => {
      const fetchMock = stubNoFetch();

      await renderAppAt(path);

      expect(screen.getByRole('heading', { level: 2, name: '페이지를 찾을 수 없습니다' })).toBeTruthy();
      const homeLink = screen.getByRole('link', { name: '홈으로 이동' });
      expect(homeLink.getAttribute('href')).toBe('/');
      // 헤더(제목, 주요 메뉴, 테마 토글)는 그대로 보인다
      expect(screen.getByRole('heading', { level: 1, name: '로컬 캐릭터 채팅' })).toBeTruthy();
      expect(screen.getByRole('navigation', { name: '주요 메뉴' })).toBeTruthy();
      expect(screen.getByRole('group', { name: '테마' })).toBeTruthy();
      // 404에서는 접두사가 같은 경로(/status/extra 등)여도 어떤 메뉴도 현재 페이지로 표시되지 않는다
      for (const link of within(screen.getByRole('navigation', { name: '주요 메뉴' })).getAllByRole('link')) {
        expect(link.getAttribute('aria-current'), `${path}: ${link.textContent}`).toBeNull();
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }

  it('404에서는 다른 화면의 제목/상세 내용이 렌더링되지 않는다', async () => {
    stubNoFetch();

    await renderAppAt('/characters/not-a-uuid/edit');

    expect(screen.queryByRole('heading', { level: 2, name: '캐릭터 편집' })).toBeNull();
    expect(screen.queryByText('준비 중')).toBeNull();
    expect(screen.queryByText(/캐릭터 ID/)).toBeNull();
  });

  it('"홈으로 이동" 링크를 누르면 홈 화면으로 이동한다', async () => {
    const user = userEvent.setup();
    const fetchMock = stubNoFetch();
    await renderAppAt('/sessions/123');

    await user.click(screen.getByRole('link', { name: '홈으로 이동' }));

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '최근 대화' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('유효한 경로', () => {
  it('/characters/new는 $id로 해석되지 않고 만들기 화면을 보여준다', async () => {
    const fetchMock = stubNoFetch();

    await renderAppAt('/characters/new');

    expect(screen.getByRole('heading', { level: 2, name: '캐릭터 만들기' })).toBeTruthy();
    expect(screen.getByText('준비 중')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(screen.getByRole('link', { name: '홈으로 이동' }).getAttribute('href')).toBe('/');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('/characters/<uuid>는 상세 화면과 편집 링크를 보여준다', async () => {
    const fetchMock = stubNoFetch();

    await renderAppAt(`/characters/${CHARACTER_ID}`);

    expect(screen.getByRole('heading', { level: 2, name: '캐릭터 상세' })).toBeTruthy();
    expect(screen.getByText('준비 중')).toBeTruthy();
    expect(screen.getByRole('link', { name: '캐릭터 편집' }).getAttribute('href')).toBe(`/characters/${CHARACTER_ID}/edit`);
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('상세의 "캐릭터 편집" 링크를 누르면 같은 ID의 편집 화면으로 이동한다', async () => {
    const user = userEvent.setup();
    stubNoFetch();
    await renderAppAt(`/characters/${CHARACTER_ID}`);

    await user.click(screen.getByRole('link', { name: '캐릭터 편집' }));

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터 편집' })).toBeTruthy();
    expect(screen.getByText(CHARACTER_ID)).toBeTruthy();
  });

  it('/characters/<uuid>/edit는 편집 화면과 검증된 ID를 보여준다', async () => {
    stubNoFetch();

    await renderAppAt(`/characters/${CHARACTER_ID}/edit`);

    expect(screen.getByRole('heading', { level: 2, name: '캐릭터 편집' })).toBeTruthy();
    expect(screen.getByText(CHARACTER_ID)).toBeTruthy();
    expect(screen.queryByRole('link', { name: '캐릭터 편집' })).toBeNull();
  });

  it('/sessions/<uuid>는 대화 화면을 보여준다', async () => {
    const fetchMock = stubNoFetch();

    await renderAppAt(`/sessions/${SESSION_ID}`);

    expect(screen.getByRole('heading', { level: 2, name: '대화' })).toBeTruthy();
    expect(screen.getByText(SESSION_ID)).toBeTruthy();
    expect(screen.getByText('준비 중')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('대문자 UUID도 스키마가 허용하는 한 올바른 경로로 처리된다', async () => {
    stubNoFetch();

    await renderAppAt(`/characters/${CHARACTER_ID.toUpperCase()}`);

    expect(screen.getByRole('heading', { level: 2, name: '캐릭터 상세' })).toBeTruthy();
  });

  it('플레이스홀더 화면의 "홈으로 이동" 링크는 홈으로 간다', async () => {
    const user = userEvent.setup();
    stubNoFetch();
    await renderAppAt(`/sessions/${SESSION_ID}`);

    await user.click(within(screen.getByRole('main')).getByRole('link', { name: '홈으로 이동' }));

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
  });
});
