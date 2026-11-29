import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeToggle } from '../src/theme/ThemeToggle';
import { useTheme } from '../src/theme/useTheme';
import { parentOf } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';
import type { FakeMediaQueryList } from './theme-support';

// 테마: 저장값 파싱, 시스템 변경 추적, 토글이 .dark와 localStorage를 갱신하는지, 잘못된 저장값 처리

function Harness() {
  const { preference, resolved, setPreference } = useTheme();
  return <ThemeToggle preference={preference} resolved={resolved} onChange={setPreference} />;
}

function isDark(): boolean {
  return document.documentElement.classList.contains('dark');
}

function radio(name: string): HTMLInputElement {
  const label = screen.getByText(name);
  const input = parentOf(label).querySelector('input');
  if (!(input instanceof HTMLInputElement)) {
    throw new Error(`radio for ${name} not found`);
  }
  return input;
}

let query: FakeMediaQueryList;

beforeEach(() => {
  resetThemeEnvironment();
  query = installMatchMedia(true);
});

describe('초기 상태', () => {
  it('저장값이 없으면 시스템을 따르고 OS가 다크면 .dark를 적용한다', () => {
    render(<Harness />);

    expect(radio('시스템').checked).toBe(true);
    expect(isDark()).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(screen.getByText('현재: 시스템 (다크)')).toBeTruthy();
  });

  it('저장값이 없고 OS가 라이트면 .dark가 없다', () => {
    query = installMatchMedia(false);

    render(<Harness />);

    expect(isDark()).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(screen.getByText('현재: 시스템 (라이트)')).toBeTruthy();
  });

  it('저장된 dark는 OS가 라이트여도 적용된다', () => {
    query = installMatchMedia(false);
    window.localStorage.setItem('lcc.theme', 'dark');

    render(<Harness />);

    expect(radio('다크').checked).toBe(true);
    expect(isDark()).toBe(true);
    expect(screen.getByText('현재: 다크')).toBeTruthy();
  });

  it('저장된 light는 OS가 다크여도 적용된다', () => {
    window.localStorage.setItem('lcc.theme', 'light');

    render(<Harness />);

    expect(radio('라이트').checked).toBe(true);
    expect(isDark()).toBe(false);
    expect(screen.getByText('현재: 라이트')).toBeTruthy();
  });

  it('잘못된 저장값은 시스템으로 취급한다 (OS 설정을 따르고 저장값을 건드리지 않는다)', () => {
    window.localStorage.setItem('lcc.theme', 'purple');

    render(<Harness />);

    expect(radio('시스템').checked).toBe(true);
    expect(isDark()).toBe(true);
    expect(window.localStorage.getItem('lcc.theme')).toBe('purple');
  });

  it('화면에는 "테마" 그룹과 세 개의 라디오 옵션이 있다', () => {
    render(<Harness />);

    const group = screen.getByRole('group', { name: '테마' });
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    expect(['시스템', '라이트', '다크'].map((name) => radio(name).value)).toEqual(['system', 'light', 'dark']);
  });
});

describe('토글 조작', () => {
  it('다크를 선택하면 .dark가 켜지고 localStorage에 저장된다', async () => {
    const user = userEvent.setup();
    query = installMatchMedia(false);
    render(<Harness />);
    expect(isDark()).toBe(false);

    await user.click(radio('다크'));

    expect(isDark()).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(window.localStorage.getItem('lcc.theme')).toBe('dark');
    expect(radio('다크').checked).toBe(true);
    expect(screen.getByText('현재: 다크')).toBeTruthy();
  });

  it('라이트를 선택하면 .dark가 꺼지고 저장된다', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(isDark()).toBe(true);

    await user.click(radio('라이트'));

    expect(isDark()).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(window.localStorage.getItem('lcc.theme')).toBe('light');
  });

  it('시스템을 다시 선택하면 OS 설정을 따르고 system으로 저장된다', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem('lcc.theme', 'light');
    render(<Harness />);
    expect(isDark()).toBe(false);

    await user.click(radio('시스템'));

    expect(isDark()).toBe(true);
    expect(window.localStorage.getItem('lcc.theme')).toBe('system');
    expect(screen.getByText('현재: 시스템 (다크)')).toBeTruthy();
  });

  it('선택한 값은 다음 마운트에도 유지된다 (새로고침 시뮬레이션)', async () => {
    const user = userEvent.setup();
    query = installMatchMedia(false);
    const first = render(<Harness />);
    await user.click(radio('다크'));
    first.unmount();
    document.documentElement.className = '';

    render(<Harness />);

    expect(radio('다크').checked).toBe(true);
    expect(isDark()).toBe(true);
  });

  it('저장소가 막혀 있어도 현재 탭에서는 전환이 동작한다', async () => {
    const user = userEvent.setup();
    query = installMatchMedia(false);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    try {
      render(<Harness />);

      await user.click(radio('다크'));

      expect(isDark()).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('키보드(방향키)로도 옵션을 바꿀 수 있다', async () => {
    const user = userEvent.setup();
    query = installMatchMedia(false);
    window.localStorage.setItem('lcc.theme', 'light');
    render(<Harness />);

    radio('라이트').focus();
    await user.keyboard('{ArrowRight}');

    expect(radio('다크').checked).toBe(true);
    expect(isDark()).toBe(true);
  });
});

describe('시스템 테마 변경 추적', () => {
  it('시스템 선택 상태에서 OS 테마가 바뀌면 즉시 반영한다', () => {
    query = installMatchMedia(false);
    render(<Harness />);
    expect(isDark()).toBe(false);

    act(() => {
      query.setMatches(true);
    });
    expect(isDark()).toBe(true);
    expect(screen.getByText('현재: 시스템 (다크)')).toBeTruthy();

    act(() => {
      query.setMatches(false);
    });
    expect(isDark()).toBe(false);
    expect(screen.getByText('현재: 시스템 (라이트)')).toBeTruthy();
  });

  it('명시적으로 라이트/다크를 고른 상태에서는 OS 변경을 무시한다', () => {
    window.localStorage.setItem('lcc.theme', 'light');
    render(<Harness />);

    act(() => {
      query.setMatches(false);
      query.setMatches(true);
    });

    expect(isDark()).toBe(false);
    expect(screen.getByText('현재: 라이트')).toBeTruthy();
  });

  it('언마운트하면 matchMedia 구독을 해제한다', () => {
    const { unmount } = render(<Harness />);
    expect(query.listenerCount).toBe(1);

    unmount();

    expect(query.listenerCount).toBe(0);
  });

  it('시스템으로 되돌린 뒤에는 다시 OS 변경을 따른다', async () => {
    const user = userEvent.setup();
    query = installMatchMedia(false);
    window.localStorage.setItem('lcc.theme', 'dark');
    render(<Harness />);

    await user.click(radio('시스템'));
    expect(isDark()).toBe(false);
    act(() => {
      query.setMatches(true);
    });

    expect(isDark()).toBe(true);
  });
});

describe('ThemeToggle 단독', () => {
  it('선택 변경을 onChange로 알린다', async () => {
    const user = userEvent.setup();
    const changes: string[] = [];
    render(
      <ThemeToggle
        preference="system"
        resolved="light"
        onChange={(value) => {
          changes.push(value);
        }}
      />,
    );

    await user.click(radio('다크'));

    expect(changes).toEqual(['dark']);
  });
});
