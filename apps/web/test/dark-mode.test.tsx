import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { renderAppAt, stubNoFetch } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 다크 모드 (AC1.5): 전체 앱에서 테마 선택이 <html>의 .dark 클래스를 토글하고, 화면 이동 후에도 유지된다

function isDark(): boolean {
  return document.documentElement.classList.contains('dark');
}

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

describe('다크 모드 (전체 앱)', () => {
  it('"다크"를 고르면 <html>에 .dark가 붙고 "라이트"를 고르면 제거된다', async () => {
    const user = userEvent.setup();
    stubNoFetch();
    await renderAppAt('/');
    expect(isDark()).toBe(false);

    await user.click(screen.getByRole('radio', { name: '다크' }));
    expect(isDark()).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');

    await user.click(screen.getByRole('radio', { name: '라이트' }));
    expect(isDark()).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('선택은 localStorage에 저장된다', async () => {
    const user = userEvent.setup();
    stubNoFetch();
    await renderAppAt('/');

    await user.click(screen.getByRole('radio', { name: '다크' }));

    expect(window.localStorage.getItem('lcc.theme')).toBe('dark');
  });

  it('"시스템"을 고르면 OS 설정을 따른다', async () => {
    const user = userEvent.setup();
    installMatchMedia(true);
    stubNoFetch();
    await renderAppAt('/');
    expect(isDark()).toBe(true);

    await user.click(screen.getByRole('radio', { name: '라이트' }));
    expect(isDark()).toBe(false);
    await user.click(screen.getByRole('radio', { name: '시스템' }));

    expect(isDark()).toBe(true);
  });

  it('화면을 이동해도 테마 선택이 유지된다 (헤더는 라우트 밖 셸)', async () => {
    const user = userEvent.setup();
    stubNoFetch();
    await renderAppAt('/');
    await user.click(screen.getByRole('radio', { name: '다크' }));

    await user.click(within(screen.getByRole('navigation', { name: '주요 메뉴' })).getByRole('link', { name: '설정' }));

    expect(await screen.findByRole('heading', { level: 2, name: '설정' })).toBeTruthy();
    expect(isDark()).toBe(true);
    expect(screen.getByRole('radio', { name: '다크' })).toHaveProperty('checked', true);
  });

  it('404 화면에서도 테마 토글이 동작한다', async () => {
    const user = userEvent.setup();
    stubNoFetch();
    await renderAppAt('/does-not-exist');

    await user.click(screen.getByRole('radio', { name: '다크' }));

    expect(isDark()).toBe(true);
  });
});
