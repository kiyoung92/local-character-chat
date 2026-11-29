import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { App } from '../src/App';
import { healthResponse, renderWithQuery, respondWith, stubFetch } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

describe('App', () => {
  beforeEach(() => {
    resetThemeEnvironment();
    installMatchMedia(false);
  });

  it('헤더(제목, 테마 토글)와 상태 페이지를 함께 보여준다', async () => {
    stubFetch(respondWith(healthResponse()));

    renderWithQuery(<App />);

    expect(screen.getByRole('heading', { level: 1, name: '로컬 캐릭터 채팅' })).toBeTruthy();
    expect(screen.getByRole('group', { name: '테마' })).toBeTruthy();
    expect(await screen.findByText('필수 구성 요소')).toBeTruthy();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('API가 꺼져 있어도 헤더와 오류 안내가 보인다 (빈 화면 아님)', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    renderWithQuery(<App />);

    expect(screen.getByRole('heading', { level: 1, name: '로컬 캐릭터 채팅' })).toBeTruthy();
    expect(await screen.findByText('API에 연결할 수 없습니다')).toBeTruthy();
  });
});
