import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { renderAppAt, stubNoFetch } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 홈 (D16): "캐릭터" 섹션의 빈 상태 + 만들기 CTA, "최근 대화" 섹션의 빈 상태. 데이터 요청 없음.

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

describe('홈 화면 (/)', () => {
  it('"캐릭터" 섹션에 빈 상태 안내와 "캐릭터 만들기" CTA가 있다', async () => {
    stubNoFetch();

    await renderAppAt('/');

    const section = screen.getByRole('region', { name: '캐릭터' });
    expect(within(section).getByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
    expect(within(section).getByText('아직 캐릭터가 없습니다')).toBeTruthy();
    expect(within(section).getByRole('link', { name: '캐릭터 만들기' }).getAttribute('href')).toBe('/characters/new');
  });

  it('"최근 대화" 섹션에 빈 상태 안내가 있다', async () => {
    stubNoFetch();

    await renderAppAt('/');

    const section = screen.getByRole('region', { name: '최근 대화' });
    expect(within(section).getByRole('heading', { level: 2, name: '최근 대화' })).toBeTruthy();
    expect(within(section).getByText('아직 대화가 없습니다.')).toBeTruthy();
  });

  it('두 섹션의 순서는 캐릭터, 최근 대화이다', async () => {
    stubNoFetch();

    await renderAppAt('/');

    const names = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(names).toEqual(['캐릭터', '최근 대화']);
  });

  it('데이터 요청을 하지 않는다 (정적 화면)', async () => {
    const fetchMock = stubNoFetch();

    await renderAppAt('/');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('"캐릭터 만들기"를 누르면 /characters/new 화면으로 이동한다', async () => {
    const user = userEvent.setup();
    stubNoFetch();
    const { router } = await renderAppAt('/');

    await user.click(screen.getByRole('link', { name: '캐릭터 만들기' }));

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터 만들기' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/characters/new');
  });
});
