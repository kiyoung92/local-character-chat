import { vi } from 'vitest';

// matchMedia 대역: prefers-color-scheme 변경을 테스트에서 직접 일으킨다

export class FakeMediaQueryList extends EventTarget implements MediaQueryList {
  readonly media: string;
  onchange: ((this: MediaQueryList, event: MediaQueryListEvent) => unknown) | null = null;
  private currentMatches: boolean;
  // 등록된 change 리스너 수 (구독 해제 검증용)
  listenerCount = 0;

  constructor(media: string, matches: boolean) {
    super();
    this.media = media;
    this.currentMatches = matches;
  }

  get matches(): boolean {
    return this.currentMatches;
  }

  override addEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean): void {
    if (type === 'change' && callback !== null) {
      this.listenerCount += 1;
    }
    super.addEventListener(type, callback, options);
  }

  override removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean): void {
    if (type === 'change' && callback !== null) {
      this.listenerCount -= 1;
    }
    super.removeEventListener(type, callback, options);
  }

  addListener(callback: ((this: MediaQueryList, event: MediaQueryListEvent) => unknown) | null): void {
    if (callback !== null) {
      this.addEventListener('change', (event) => {
        if (event instanceof MediaQueryListEvent) {
          callback.call(this, event);
        }
      });
    }
  }

  removeListener(): void {
    // 레거시 API: 이 대역에서는 쓰지 않는다
  }

  // 시스템 테마가 바뀐 것처럼 change 이벤트를 낸다
  setMatches(matches: boolean): void {
    this.currentMatches = matches;
    this.dispatchEvent(new Event('change'));
  }
}

// window.matchMedia를 대체하고 prefers-color-scheme: dark 쿼리 객체를 돌려준다
export function installMatchMedia(prefersDark: boolean): FakeMediaQueryList {
  const darkQuery = new FakeMediaQueryList('(prefers-color-scheme: dark)', prefersDark);
  const matchMedia = vi.fn((query: string): MediaQueryList => (query === darkQuery.media ? darkQuery : new FakeMediaQueryList(query, false)));
  // vitest의 전역 window는 jsdom 창의 사본이다. 문서에서 실행되는 스크립트(index.html 인라인 스크립트)가 보는
  // 실제 창(document.defaultView)에도 함께 설치한다.
  for (const target of [window, document.defaultView]) {
    if (target !== null) {
      Object.defineProperty(target, 'matchMedia', { configurable: true, writable: true, value: matchMedia });
    }
  }
  return darkQuery;
}

// 각 테스트 전에 문서와 저장소를 초기 상태로 되돌린다
export function resetThemeEnvironment(): void {
  window.localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
}
