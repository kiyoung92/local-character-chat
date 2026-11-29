import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiErrorResponse, asButton, deferred, jsonResponse, makeCharacter, renderAppAt, stubCharacterApi } from './support';
import type { CharacterApiOptions } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 토큰 추정 (AC18, T9): 입력이 멈춘 뒤 300ms에 서버에 묻고, 새 입력이면 이전 요청을 취소한다.
// 0 토큰(세는 필드가 비어 있음)은 요청하지 않는다. 한도(3,000) 초과는 polite 경고이고 저장은 막지 않는다.
// 디바운스는 가짜 타이머로 검증한다 (setTimeout/clearTimeout만 가짜로 두고, 응답은 마이크로태스크로 흘려 보낸다).

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

afterEach(() => {
  vi.useRealTimers();
});

const ESTIMATE_PATH = '/api/characters/token-estimate';
const DEBOUNCE_MS = 300;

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

// 가짜 시간을 흘려 보내고 그동안 생긴 비동기 작업(요청, 상태 갱신)을 끝낸다
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function summaryText(): string {
  const element = screen.getByText(/^(예상 토큰|토큰 수를|입력 한도를)/);
  return element.textContent;
}

function summaryElement(): HTMLElement {
  return screen.getByText(/^(예상 토큰|토큰 수를|입력 한도를)/);
}

// 경고 영역: 항상 그려져 있는 role=status 중 토큰 한도 경고를 담는 쪽
function warningRegion(): HTMLElement {
  const regions = screen.getAllByRole('status').filter((region) => region.getAttribute('aria-live') === 'polite' && region.className.includes('text-status-down-fg'));
  const region = regions[0];
  if (region === undefined) {
    throw new Error('warning region not found');
  }
  return region;
}

function bodyKeys(request: { readonly body: unknown } | undefined): readonly string[] {
  const body = request?.body;
  return typeof body === 'object' && body !== null ? Object.keys(body).sort() : [];
}

// 가짜 타이머는 화면을 그린 뒤에 켠다 (라우터 초기 로드가 실제 타이머로 끝나도록)
async function openNew(options: CharacterApiOptions = {}) {
  const api = stubCharacterApi([], options);
  const rendered = await renderAppAt('/characters/new');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return { api, ...rendered };
}

describe('요청 시점 (디바운스 300ms)', () => {
  it('열자마자, 그리고 이름만 입력했을 때는 요청하지 않고 "예상 토큰 0 / 3,000"을 보여준다', async () => {
    const { api } = await openNew();

    expect(summaryText()).toBe('예상 토큰 0 / 3,000');
    setValue('이름', '이름만');
    setValue('첫 인사', '세지 않는 필드');
    await advance(5_000);

    expect(api.estimates()).toEqual([]);
    expect(summaryText()).toBe('예상 토큰 0 / 3,000');
  });

  it('정의 필드를 입력하면 299ms에는 요청하지 않고 300ms에 정확히 한 번 요청한다 (본문은 정의 필드 다섯 개만)', async () => {
    const { api } = await openNew();

    setValue('설명', '캐릭터 설명');
    await advance(DEBOUNCE_MS - 1);
    expect(api.estimates()).toHaveLength(0);

    await advance(1);
    expect(api.estimates()).toHaveLength(1);
    const request = api.estimates()[0];
    expect(request?.method).toBe('POST');
    expect(request?.headers['content-type']).toBe('application/json');
    expect(request?.body).toEqual({ systemPrompt: '', description: '캐릭터 설명', personality: '', scenario: '', exampleDialogs: [] });
    expect(bodyKeys(request)).toEqual(['description', 'exampleDialogs', 'personality', 'scenario', 'systemPrompt']);
  });

  it('연달아 입력하면 마지막 입력 300ms 뒤에 한 번만 요청하고, 최신 내용을 보낸다', async () => {
    const { api } = await openNew();

    setValue('설명', '첫');
    await advance(200);
    setValue('설명', '첫 둘');
    await advance(200);
    setValue('설명', '첫 둘 셋');
    await advance(DEBOUNCE_MS - 1);
    expect(api.estimates()).toHaveLength(0);

    await advance(1);

    expect(api.estimates()).toHaveLength(1);
    expect(api.estimates()[0]?.body).toMatchObject({ description: '첫 둘 셋' });
  });

  it('정의에 들어가는 모든 필드(시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화)가 본문에 실리고, 첫 인사/대체 인사/대화 기록 뒤 지시는 실리지 않는다', async () => {
    const { api } = await openNew();
    fireEvent.click(screen.getByRole('button', { name: '예시 대화 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '예시 대화 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '대체 인사 추가' }));
    setValue('예시 대화 1', '{{user}}: 안녕');
    setValue('예시 대화 2', '   ');
    setValue('대체 인사 1', '세지 않는 대체 인사');
    setValue('성격', '성격');
    setValue('시나리오', '시나리오');
    setValue('설명', '설명');
    setValue('첫 인사', '세지 않는 첫 인사');
    fireEvent.change(screen.getByLabelText('시스템 프롬프트'), { target: { value: '시스템' } });
    fireEvent.change(screen.getByLabelText('대화 기록 뒤 지시'), { target: { value: '세지 않는 지시' } });

    await advance(DEBOUNCE_MS);

    expect(api.estimates()).toHaveLength(1);
    expect(api.estimates()[0]?.body).toEqual({
      systemPrompt: '시스템',
      description: '설명',
      personality: '성격',
      scenario: '시나리오',
      exampleDialogs: ['{{user}}: 안녕'],
    });
  });

  it('이전 요청이 진행 중일 때 새 입력이 오면 이전 요청을 취소하고, 늦게 온 이전 결과는 무시한다', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    let call = 0;
    const { api } = await openNew({
      intercept: (request) => {
        if (request.path !== ESTIMATE_PATH) {
          return undefined;
        }
        call += 1;
        return call === 1 ? first.promise : second.promise;
      },
    });
    setValue('설명', '처음');
    await advance(DEBOUNCE_MS);
    expect(api.estimates()).toHaveLength(1);
    const firstRequest = api.estimates()[0];
    expect(firstRequest?.signal?.aborted).toBe(false);
    expect(summaryText()).toBe('토큰 수를 계산하는 중…');

    setValue('설명', '처음 그리고 다음');
    // 새 입력이 오는 순간(디바운스 대기 중) 이전 요청은 이미 취소된다
    expect(firstRequest?.signal?.aborted).toBe(true);
    await advance(DEBOUNCE_MS);
    expect(api.estimates()).toHaveLength(2);
    expect(api.estimates()[1]?.signal?.aborted).toBe(false);

    // 취소된 첫 요청이 뒤늦게 큰 값으로 끝나도 화면에 반영되지 않는다
    await act(async () => {
      first.resolve(jsonResponse({ tokens: 2_999, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3_000 }));
      await first.promise;
    });
    expect(summaryText()).not.toContain('2,999');
    await act(async () => {
      second.resolve(jsonResponse({ tokens: 12, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3_000 }));
      await second.promise;
    });
    expect(summaryText()).toBe('예상 토큰 12 / 3,000 (Qwen/Qwen3-8B 기준)');
  });

  it('요청 없이 취소되는 일도 없다: 한 번 끝난 요청의 신호는 취소되지 않는다', async () => {
    const { api } = await openNew();
    setValue('설명', '내용');
    await advance(DEBOUNCE_MS);

    expect(api.estimates()[0]?.signal?.aborted).toBe(false);
    await advance(1_000);
    expect(api.estimates()).toHaveLength(1);
  });

  it('화면을 떠나면(언마운트) 진행 중인 요청을 취소한다', async () => {
    const pending = deferred<Response>();
    const { api, unmount } = await openNew({ intercept: (request) => (request.path === ESTIMATE_PATH ? pending.promise : undefined) });
    setValue('설명', '내용');
    await advance(DEBOUNCE_MS);
    const request = api.estimates()[0];
    expect(request?.signal?.aborted).toBe(false);

    unmount();

    expect(request?.signal?.aborted).toBe(true);
    // 언마운트 뒤 타이머가 남아 새 요청을 만들지도 않는다
    await advance(5_000);
    expect(api.estimates()).toHaveLength(1);
  });

  it('입력을 모두 지우면 요청 없이 0 토큰으로 돌아가고, 대기 중이던 요청은 취소된다', async () => {
    const { api } = await openNew({
      estimate: () => ({ tokens: 40, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3_000 }),
    });
    setValue('설명', '내용');
    await advance(DEBOUNCE_MS);
    expect(summaryText()).toBe('예상 토큰 40 / 3,000 (Qwen/Qwen3-8B 기준)');

    setValue('설명', '');
    await advance(5_000);

    expect(api.estimates()).toHaveLength(1);
    expect(summaryText()).toContain('예상 토큰 0 / 3,000');
  });

  it('입력을 지우는 도중 대기 중이던 요청은 보내지 않는다', async () => {
    const { api } = await openNew();
    setValue('설명', '내용');
    await advance(DEBOUNCE_MS - 100);

    setValue('설명', '');
    await advance(5_000);

    expect(api.estimates()).toEqual([]);
  });

  it('공백뿐인 예시 대화만 있어도 0 토큰이고 요청하지 않는다', async () => {
    const { api } = await openNew();
    fireEvent.click(screen.getByRole('button', { name: '예시 대화 추가' }));
    setValue('예시 대화 1', '   ');

    await advance(5_000);

    expect(api.estimates()).toEqual([]);
    expect(summaryText()).toBe('예상 토큰 0 / 3,000');
  });
});

describe('표시 (T9, 한도 경고)', () => {
  it('첫 결과를 기다리는 동안 "토큰 수를 계산하는 중…"(aria-busy)을 보여주고, 결과가 오면 실제 토크나이저 이름을 붙인다', async () => {
    const pending = deferred<Response>();
    await openNew({ intercept: (request) => (request.path === ESTIMATE_PATH ? pending.promise : undefined) });
    setValue('설명', '내용');
    await advance(DEBOUNCE_MS);

    expect(summaryText()).toBe('토큰 수를 계산하는 중…');
    expect(summaryElement().getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      pending.resolve(jsonResponse({ tokens: 1_234, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3_000 }));
      await pending.promise;
    });

    expect(summaryText()).toBe('예상 토큰 1,234 / 3,000 (Qwen/Qwen3-8B 기준)');
    expect(summaryElement().getAttribute('aria-busy')).toBe('false');
  });

  it('다시 계산하는 동안에는 이전 값을 유지하고 aria-busy를 켠다', async () => {
    const second = deferred<Response>();
    let call = 0;
    await openNew({
      intercept: (request) => {
        if (request.path !== ESTIMATE_PATH) {
          return undefined;
        }
        call += 1;
        return call === 1 ? jsonResponse({ tokens: 100, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3_000 }) : second.promise;
      },
    });
    setValue('설명', '하나');
    await advance(DEBOUNCE_MS);
    expect(summaryText()).toBe('예상 토큰 100 / 3,000 (Qwen/Qwen3-8B 기준)');

    setValue('설명', '하나 둘');
    await advance(DEBOUNCE_MS);

    expect(summaryText()).toBe('예상 토큰 100 / 3,000 (Qwen/Qwen3-8B 기준)');
    expect(summaryElement().getAttribute('aria-busy')).toBe('true');
    await act(async () => {
      second.resolve(jsonResponse({ tokens: 150, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3_000 }));
      await second.promise;
    });
    expect(summaryText()).toBe('예상 토큰 150 / 3,000 (Qwen/Qwen3-8B 기준)');
    expect(summaryElement().getAttribute('aria-busy')).toBe('false');
  });

  it('근사치(heuristic) 추정은 "(대략적인 추정)"으로 표시하고 토크나이저 이름은 쓰지 않는다 (T9)', async () => {
    await openNew({ estimate: () => ({ tokens: 321, method: 'heuristic', tokenizer: null, budget: 3_000 }) });
    setValue('설명', '내용');

    await advance(DEBOUNCE_MS);

    expect(summaryText()).toBe('예상 토큰 321 / 3,000 (대략적인 추정)');
    expect(summaryText()).not.toContain('기준');
  });

  it('숫자는 천 단위 구분으로 보여주고, 한도(3,000)와 같으면 경고가 없다', async () => {
    await openNew({ estimate: () => ({ tokens: 3_000, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3_000 }) });
    setValue('설명', '내용');

    await advance(DEBOUNCE_MS);

    expect(summaryText()).toBe('예상 토큰 3,000 / 3,000 (Qwen/Qwen3-8B 기준)');
    expect(warningRegion().textContent).toBe('');
  });

  it('한도를 넘으면 숫자가 든 polite 경고를 같은 영역에 보여주고, 다시 줄면 사라진다. 저장은 막지 않는다', async () => {
    const tokens = [3_001, 2_000];
    let call = 0;
    await openNew({
      estimate: () => {
        const value = tokens[Math.min(call, tokens.length - 1)] ?? 0;
        call += 1;
        return { tokens: value, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3_000 };
      },
    });
    const region = warningRegion();
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.textContent).toBe('');
    setValue('이름', '저장은 가능');
    setValue('설명', '긴 정의');

    await advance(DEBOUNCE_MS);

    // 같은 DOM 노드가 내용만 바뀐다 (스크린 리더가 변경을 읽는다)
    expect(warningRegion()).toBe(region);
    expect(region.textContent).toBe('캐릭터 정의가 권장 한도 3,000 토큰을 넘습니다 (예상 3,001 토큰). 저장은 할 수 있습니다.');
    expect(summaryText()).toBe('예상 토큰 3,001 / 3,000 (Qwen/Qwen3-8B 기준)');
    const save = asButton(screen.getByRole('button', { name: '저장' }));
    expect(save.disabled).toBe(false);
    expect(save.getAttribute('aria-disabled')).toBeNull();

    setValue('설명', '줄인 정의');
    await advance(DEBOUNCE_MS);

    expect(region.textContent).toBe('');
    expect(summaryText()).toBe('예상 토큰 2,000 / 3,000 (Qwen/Qwen3-8B 기준)');
  });

  it('한도를 넘은 채로도 저장 요청을 보낼 수 있다', async () => {
    const { api } = await openNew({ estimate: () => ({ tokens: 9_999, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3_000 }) });
    setValue('이름', '긴 정의 예시');
    setValue('설명', '긴 정의');
    await advance(DEBOUNCE_MS);
    expect(warningRegion().textContent).toContain('9,999');

    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await advance(0);

    expect(api.mutations().map((request) => `${request.method} ${request.path}`)).toEqual(['POST /api/characters']);
  });

  it('추정 요청이 실패하면 "토큰 수를 계산하지 못했습니다"를 보여주고 저장은 그대로 가능하다', async () => {
    const { api } = await openNew({
      intercept: (request) => (request.path === ESTIMATE_PATH ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    setValue('이름', '추정 실패 예시');
    setValue('설명', '내용');

    await advance(DEBOUNCE_MS);

    expect(summaryText()).toBe('토큰 수를 계산하지 못했습니다');
    expect(warningRegion().textContent).toBe('');
    const save = asButton(screen.getByRole('button', { name: '저장' }));
    expect(save.disabled).toBe(false);
    expect(save.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(save);
    await advance(0);
    expect(api.mutations().map((request) => `${request.method} ${request.path}`)).toEqual(['POST /api/characters']);
  });

  it('실패 뒤 입력을 고치면 다시 요청해 정상 값을 보여준다', async () => {
    let failing = true;
    const { api } = await openNew({
      intercept: (request) => (request.path === ESTIMATE_PATH && failing ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    setValue('설명', '내용');
    await advance(DEBOUNCE_MS);
    expect(summaryText()).toBe('토큰 수를 계산하지 못했습니다');

    failing = false;
    setValue('설명', '내용 수정');
    await advance(DEBOUNCE_MS);

    expect(api.estimates()).toHaveLength(2);
    expect(summaryText()).toMatch(/^예상 토큰 \d+ \/ 3,000 \(Qwen\/Qwen3-8B 기준\)$/);
  });

  it('네트워크 오류도 같은 실패 문구이다', async () => {
    const api = stubCharacterApi([], {
      intercept: (request) => (request.path === ESTIMATE_PATH ? Promise.reject(new TypeError('Failed to fetch')) : undefined),
    });
    await renderAppAt('/characters/new');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    setValue('설명', '내용');

    await advance(DEBOUNCE_MS);

    expect(api.estimates()).toHaveLength(1);
    expect(summaryText()).toBe('토큰 수를 계산하지 못했습니다');
  });

  it('한도를 넘는 입력(설명 20001자)은 요청 없이 안내만 보여준다', async () => {
    const { api } = await openNew();

    setValue('설명', '가'.repeat(20_001));
    await advance(5_000);

    expect(api.estimates()).toEqual([]);
    expect(summaryText()).toBe('입력 한도를 넘은 항목이 있어 토큰 수를 계산하지 않았습니다.');
    // 한도 안으로 줄이면 다시 계산한다
    setValue('설명', '가'.repeat(100));
    await advance(DEBOUNCE_MS);
    expect(api.estimates()).toHaveLength(1);
  });
});

describe('편집 화면', () => {
  // 가짜 타이머를 켠 채 화면을 열고, 라우터가 끝날 만큼 시간을 흘린다. 반환 시점은 가짜 시계로 0 ~ OPEN_WINDOW_MS 사이이다.
  const OPEN_WINDOW_MS = 50;
  async function openEdit(overrides: Parameters<typeof makeCharacter>[0], options: CharacterApiOptions = {}) {
    const character = makeCharacter({ name: '예시 캐릭터', ...overrides });
    const api = stubCharacterApi([character], options);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const rendering = renderAppAt(`/characters/${character.id}/edit`);
    await advance(OPEN_WINDOW_MS);
    const rendered = await rendering;
    await advance(0);
    return { api, character, ...rendered };
  }

  it('저장된 정의가 있으면 열고 300ms 뒤 한 번 추정한다', async () => {
    const { api } = await openEdit({ currentVersion: { description: '저장된 설명', exampleDialogs: ['{{user}}: 안녕'] } });
    expect(screen.getByRole('heading', { level: 2, name: '‘예시 캐릭터’ 편집' })).toBeTruthy();

    // 편집기는 늦어도 OPEN_WINDOW_MS에 열렸으므로, 그 시점 + 300ms 전에는 요청이 없고 이후에는 있다
    expect(api.estimates()).toHaveLength(0);
    await advance(DEBOUNCE_MS);

    expect(api.estimates()).toHaveLength(1);
    expect(api.estimates()[0]?.body).toEqual({
      systemPrompt: '',
      description: '저장된 설명',
      personality: '',
      scenario: '',
      exampleDialogs: ['{{user}}: 안녕'],
    });
    expect(within(screen.getByRole('main')).getByText(/^예상 토큰 \d+ \/ 3,000/)).toBeTruthy();
  });

  it('저장된 정의가 비어 있으면 열어도 요청하지 않는다', async () => {
    const { api } = await openEdit({});
    expect(screen.getByRole('heading', { level: 2, name: '‘예시 캐릭터’ 편집' })).toBeTruthy();

    await advance(5_000);

    expect(api.estimates()).toEqual([]);
    expect(summaryText()).toBe('예상 토큰 0 / 3,000');
  });
});
