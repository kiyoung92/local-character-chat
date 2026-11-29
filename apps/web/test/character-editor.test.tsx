import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  apiErrorResponse,
  asButton,
  deferred,
  jsonResponse,
  makeCharacter,
  renderAppAt,
  stubCharacterApi,
} from './support';
import type { CharacterApiOptions, CharacterApiRequest } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 캐릭터 만들기/편집 폼 (AC16, AC17, AC19 ~ AC22, AC26 + 편집 저장 흐름, 편집 화면의 로딩/404/오류).
// 토큰 추정은 character-token-estimate.test.tsx, 이동 차단은 unsaved-changes.test.tsx에서 다룬다.

// 캐릭터 조회는 서버 오류일 때 처음 1회 + 재시도 3회까지 시도한다 (404는 재시도하지 않는다)
const FAILED_LOAD_ATTEMPTS = 4;

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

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

function saveButton(): HTMLButtonElement {
  return asButton(screen.getByRole('button', { name: '저장' }));
}

function detailsElement(): HTMLDetailsElement {
  const details = screen.getByText('고급').closest('details');
  if (details === null) {
    throw new Error('details not found');
  }
  return details;
}

function accessibleLabel(element: Element | null): string {
  if (!(element instanceof HTMLElement)) {
    return '';
  }
  const label = element.getAttribute('aria-label');
  if (label !== null) {
    return label;
  }
  const labelled = element.id === '' ? null : document.querySelector(`label[for="${element.id}"]`);
  return labelled?.textContent ?? element.textContent;
}

function precedes(first: HTMLElement, second: HTMLElement): boolean {
  return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

function describedByIds(element: HTMLElement): readonly string[] {
  return (element.getAttribute('aria-describedby') ?? '').split(' ').filter((id) => id !== '');
}

function summary(request: CharacterApiRequest): string {
  return `${request.method} ${request.path}`;
}

function bodyOf(request: CharacterApiRequest | undefined): Record<string, unknown> {
  const body = request?.body;
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    return Object.fromEntries(Object.entries(body));
  }
  throw new Error('request has no JSON object body');
}

async function openNew(initial: Parameters<typeof stubCharacterApi>[0] = [], options: CharacterApiOptions = {}) {
  const api = stubCharacterApi(initial, options);
  const rendered = await renderAppAt('/characters/new');
  return { api, ...rendered };
}

async function openEdit(overrides: Parameters<typeof makeCharacter>[0] = {}, options: CharacterApiOptions = {}) {
  const character = makeCharacter({
    name: '예시 캐릭터',
    ...overrides,
    currentVersion: { versionNo: 3, description: '기존 설명', greeting: '기존 인사', ...overrides.currentVersion },
  });
  const api = stubCharacterApi([character], options);
  const rendered = await renderAppAt(`/characters/${character.id}/edit`);
  await screen.findByRole('heading', { level: 2, name: `‘${character.name}’ 편집` });
  return { api, character, ...rendered };
}

describe('만들기 화면: 구성 (AC16, AC17)', () => {
  it('제목은 "캐릭터 만들기"이고 폼은 제목으로 이름이 붙으며, 열자마자 요청하지 않는다', async () => {
    const { api } = await openNew();

    expect(screen.getByRole('heading', { level: 2, name: '캐릭터 만들기' })).toBeTruthy();
    expect(screen.getByRole('form', { name: '캐릭터 만들기' })).toBeTruthy();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('필드가 이름, 설명, 성격, 시나리오, 첫 인사, 대체 인사, 예시 대화, 언어, 고급 순서로 있다', async () => {
    await openNew();

    const ordered: readonly HTMLElement[] = [
      textbox('이름'),
      textbox('설명'),
      textbox('성격'),
      textbox('시나리오'),
      textbox('첫 인사'),
      screen.getByRole('group', { name: '대체 인사' }),
      screen.getByRole('group', { name: '예시 대화' }),
      screen.getByRole('group', { name: '언어' }),
      screen.getByText('고급'),
    ];
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1];
      const current = ordered[index];
      expect(previous !== undefined && current !== undefined && precedes(previous, current), `${String(index)}번째 필드 순서`).toBe(true);
    }
  });

  it('"고급"은 닫혀 있고 시스템 프롬프트와 대화 기록 뒤 지시만 그 안에 있다', async () => {
    await openNew();

    const details = detailsElement();
    expect(details.open).toBe(false);
    expect(within(details).getByLabelText('시스템 프롬프트')).toBeTruthy();
    expect(within(details).getByLabelText('대화 기록 뒤 지시')).toBeTruthy();
    for (const label of ['이름', '설명', '성격', '시나리오', '첫 인사']) {
      expect(within(details).queryByLabelText(label), label).toBeNull();
    }
    expect(within(details).queryByRole('group', { name: '언어' })).toBeNull();
  });

  it('제작자 메모/태그/공개 범위/아바타 입력은 없다', async () => {
    await openNew();

    for (const pattern of [/제작자|크리에이터/, /태그/, /공개/, /아바타|이미지/, /creator/i, /visibility/i]) {
      expect(screen.queryByLabelText(pattern), String(pattern)).toBeNull();
    }
  });

  it('언어는 한국어(기본 선택)/English/日本語 라디오이고 고르면 바뀐다', async () => {
    const user = userEvent.setup();
    await openNew();

    const group = screen.getByRole('group', { name: '언어' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((radio) => radio.getAttribute('value'))).toEqual(['ko', 'en', 'ja']);
    expect(within(group).getByRole('radio', { name: '한국어' })).toHaveProperty('checked', true);
    expect(within(group).getByRole('radio', { name: 'English' })).toHaveProperty('checked', false);
    expect(within(group).getByRole('radio', { name: '日本語' })).toHaveProperty('checked', false);

    await user.click(within(group).getByRole('radio', { name: '日本語' }));

    expect(within(group).getByRole('radio', { name: '日本語' })).toHaveProperty('checked', true);
    expect(within(group).getByRole('radio', { name: '한국어' })).toHaveProperty('checked', false);
  });

  it('글자 수 안내("n/최대")가 각 입력에 aria-describedby로 연결되고 입력하면 갱신된다', async () => {
    await openNew();
    const expectedMax: Readonly<Record<string, string>> = {
      이름: '80',
      설명: '20000',
      성격: '10000',
      시나리오: '10000',
      '첫 인사': '10000',
      '시스템 프롬프트': '10000',
      '대화 기록 뒤 지시': '5000',
    };

    for (const [label, max] of Object.entries(expectedMax)) {
      const field = screen.getByLabelText(label);
      const counter = describedByIds(field)
        .map((id) => document.getElementById(id))
        .find((element) => element?.textContent === `0/${max}`);
      expect(counter, `${label} 글자 수 안내`).toBeTruthy();
    }

    setValue('이름', '예시');
    const nameCounter = describedByIds(textbox('이름'))
      .map((id) => document.getElementById(id))
      .find((element) => element?.textContent === '2/80');
    expect(nameCounter).toBeTruthy();
  });

  it('모든 입력/버튼은 접근 가능한 이름이 있고 제목은 h1 -> h2 순서이다 (AC26)', async () => {
    const user = userEvent.setup();
    await openNew();
    await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));
    await user.click(screen.getByRole('button', { name: '예시 대화 추가' }));

    const form = within(screen.getByRole('form', { name: '캐릭터 만들기' }));
    for (const control of [...form.getAllByRole('textbox'), ...form.getAllByRole('radio'), ...form.getAllByRole('button')]) {
      expect(accessibleLabel(control).trim(), control.outerHTML).not.toBe('');
    }
    const levels = screen.getAllByRole('heading').map((heading) => heading.tagName);
    expect(levels).toEqual(['H1', 'H2']);
  });

  it('키보드만으로 모든 컨트롤을 순서대로 지나 저장/취소까지 갈 수 있다 (AC26)', async () => {
    const user = userEvent.setup();
    await openNew();
    textbox('이름').focus();

    const visited: string[] = [];
    for (let step = 0; step < 12; step += 1) {
      await user.tab();
      visited.push(accessibleLabel(document.activeElement));
    }

    // jsdom은 닫힌 <details> 안의 입력도 탭 대상으로 보므로 고급 안의 두 필드가 끼어 있다 (실제 브라우저에서는 열어야 닿는다)
    expect(visited).toEqual([
      '설명',
      '성격',
      '시나리오',
      '첫 인사',
      '대체 인사 추가',
      '예시 대화 추가',
      '한국어',
      '고급',
      '시스템 프롬프트',
      '대화 기록 뒤 지시',
      '저장',
      '취소',
    ]);
  });
});

describe('만들기 화면: 저장 흐름', () => {
  it('입력한 내용을 한 번의 POST로 보내고 상세 화면으로 이동해 "저장했습니다"를 알리고 제목에 포커스한다', async () => {
    const user = userEvent.setup();
    const { api, router } = await openNew();
    await user.type(textbox('이름'), '새 캐릭터');
    setValue('설명', '캐릭터 설명');
    setValue('성격', '다정함');
    setValue('시나리오', '시나리오 내용');
    setValue('첫 인사', '안녕하세요');
    await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));
    setValue('대체 인사 1', '반갑습니다');
    await user.click(screen.getByRole('button', { name: '예시 대화 추가' }));
    setValue('예시 대화 1', '{{user}}: 안녕\n{{char}}: 안녕하세요');
    await user.click(screen.getByRole('radio', { name: 'English' }));
    detailsElement().open = true;
    setValue('시스템 프롬프트', '시스템 지시');
    setValue('대화 기록 뒤 지시', '기록 뒤 지시');

    await user.click(saveButton());

    const heading = await screen.findByRole('heading', { level: 2, name: '새 캐릭터' });
    const posts = api.mutations();
    expect(posts.map(summary)).toEqual(['POST /api/characters']);
    expect(posts[0]?.headers['content-type']).toBe('application/json');
    expect(bodyOf(posts[0])).toEqual({
      name: '새 캐릭터',
      description: '캐릭터 설명',
      personality: '다정함',
      scenario: '시나리오 내용',
      greeting: '안녕하세요',
      alternateGreetings: ['반갑습니다'],
      exampleDialogs: ['{{user}}: 안녕\n{{char}}: 안녕하세요'],
      systemPrompt: '시스템 지시',
      postHistoryInstructions: '기록 뒤 지시',
      lang: 'en',
    });
    expect(router.state.location.pathname).toBe(`/characters/${api.state[0]?.id ?? ''}`);
    expect(router.state.location.pathname).not.toBe('/characters/new');
    expect(await screen.findByText('저장했습니다')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });

  it('이름만 입력해도 저장된다 (나머지는 기본값: 빈 값, 목록 없음, 언어 ko)', async () => {
    const user = userEvent.setup();
    const { api } = await openNew();
    await user.type(textbox('이름'), '이름뿐');

    await user.click(saveButton());

    await screen.findByRole('heading', { level: 2, name: '이름뿐' });
    expect(bodyOf(api.mutations()[0])).toEqual({
      name: '이름뿐',
      description: '',
      personality: '',
      scenario: '',
      greeting: '',
      alternateGreetings: [],
      exampleDialogs: [],
      systemPrompt: '',
      postHistoryInstructions: '',
      lang: 'ko',
    });
  });

  it('Enter로도 저장되고, "취소"는 홈(/)으로 가는 링크이다', async () => {
    const user = userEvent.setup();
    const { api } = await openNew();
    expect(screen.getByRole('link', { name: '취소' }).getAttribute('href')).toBe('/');

    await user.type(textbox('이름'), '엔터 저장{Enter}');

    await screen.findByRole('heading', { level: 2, name: '엔터 저장' });
    expect(api.mutations()).toHaveLength(1);
  });

  it('저장 중에는 aria-disabled/aria-busy ("저장 중…")이고 포커스를 유지하며 요청은 정확히 하나뿐이다 (AC19)', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const created = makeCharacter({ name: '느린 저장' });
    const { api } = await openNew([], { intercept: (request) => (request.method === 'POST' ? pending.promise : undefined) });
    await user.type(textbox('이름'), '느린 저장');
    const button = saveButton();

    await user.click(button);

    const busy = asButton(await screen.findByRole('button', { name: '저장 중…' }));
    expect(busy).toBe(button);
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.disabled).toBe(false);
    expect(document.activeElement).toBe(busy);

    // 더블 클릭, 다시 클릭, Enter 제출 모두 새 요청을 만들지 않는다
    await user.dblClick(busy);
    await user.click(busy);
    await user.type(textbox('이름'), '{Enter}');
    expect(api.mutations()).toHaveLength(1);

    pending.resolve(jsonResponse(created, 201));
    await screen.findByRole('heading', { level: 2, name: '느린 저장' });
    expect(api.mutations()).toHaveLength(1);
  });

  it('저장이 실패하면 입력을 그대로 두고 오류 안내를 보여준 뒤 다시 저장할 수 있다', async () => {
    const user = userEvent.setup();
    let failing = true;
    const { api } = await openNew([], {
      intercept: (request) => (request.method === 'POST' && failing ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    await user.type(textbox('이름'), '재시도 예시');
    setValue('설명', '남아 있어야 하는 설명');

    await user.click(saveButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('저장하지 못했습니다. 잠시 후 다시 시도하세요.');
    expect(textbox('이름')).toHaveProperty('value', '재시도 예시');
    expect(textbox('설명')).toHaveProperty('value', '남아 있어야 하는 설명');
    expect(saveButton().getAttribute('aria-disabled')).toBeNull();
    expect(saveButton().getAttribute('aria-busy')).toBe('false');

    failing = false;
    await user.click(saveButton());

    await screen.findByRole('heading', { level: 2, name: '재시도 예시' });
    expect(api.mutations()).toHaveLength(2);
  });
});

describe('입력 검증 오류 (AC21)', () => {
  it('이름이 비어 있으면 요청 없이 필드 오류를 보여주고 이름에 포커스한다 (aria-invalid, aria-describedby)', async () => {
    const user = userEvent.setup();
    const { api } = await openNew();

    await user.click(saveButton());

    const name = textbox('이름');
    const error = screen.getByText('이름을 입력하세요.');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(describedByIds(name)[0]).toBe(error.id);
    expect(describedByIds(name)).toHaveLength(2);
    expect(document.activeElement).toBe(name);
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('공백뿐인 이름도 같은 오류이고, 고치면 오류와 aria-invalid가 사라진다', async () => {
    const user = userEvent.setup();
    await openNew();
    await user.type(textbox('이름'), '   ');
    await user.click(saveButton());
    expect(screen.getByText('이름을 입력하세요.')).toBeTruthy();

    await user.type(textbox('이름'), '예시');

    expect(screen.queryByText('이름을 입력하세요.')).toBeNull();
    expect(textbox('이름').getAttribute('aria-invalid')).toBeNull();
    expect(describedByIds(textbox('이름'))).toHaveLength(1);
  });

  it('길이 한도를 넘으면 해당 필드에 한국어 오류를 보여주고 요청하지 않는다 (이름 81자, 설명 20001자)', async () => {
    const user = userEvent.setup();
    const { api } = await openNew();
    setValue('이름', '가'.repeat(81));
    setValue('설명', '나'.repeat(20_001));

    await user.click(saveButton());

    expect(screen.getByText('이름은 80자 이하로 입력하세요.')).toBeTruthy();
    expect(screen.getByText('설명은 20000자 이하로 입력하세요.')).toBeTruthy();
    expect(textbox('이름').getAttribute('aria-invalid')).toBe('true');
    expect(textbox('설명').getAttribute('aria-invalid')).toBe('true');
    // DOM 순서상 첫 번째 잘못된 입력에 포커스한다
    expect(document.activeElement).toBe(textbox('이름'));
    expect(api.mutations()).toEqual([]);
  });

  it('비어 있는 대체 인사 항목은 그 항목에 오류를 붙이고 포커스한다 (항목 삭제 안내)', async () => {
    const user = userEvent.setup();
    const { api } = await openNew();
    await user.type(textbox('이름'), '예시');
    await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));
    await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));
    setValue('대체 인사 2', '내용 있음');

    await user.click(saveButton());

    const first = textbox('대체 인사 1');
    const error = screen.getByText('내용을 입력하거나 이 항목을 삭제하세요.');
    expect(first.getAttribute('aria-invalid')).toBe('true');
    expect(describedByIds(first)[0]).toBe(error.id);
    expect(textbox('대체 인사 2').getAttribute('aria-invalid')).toBeNull();
    expect(document.activeElement).toBe(first);
    expect(api.mutations()).toEqual([]);

    // 항목을 고치면 그 항목의 오류만 사라진다
    await user.type(first, '채움');
    expect(screen.queryByText('내용을 입력하거나 이 항목을 삭제하세요.')).toBeNull();
    expect(first.getAttribute('aria-invalid')).toBeNull();
  });

  it('서버 400의 필드 경로(name, description)와 목록 항목 경로(alternateGreetings.2)를 해당 입력에 연결하고 첫 잘못된 입력에 포커스한다', async () => {
    const user = userEvent.setup();
    const { api } = await openNew([], {
      intercept: (request) =>
        request.method === 'POST'
          ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [
              { path: 'alternateGreetings.2', message: '서버: 세 번째 대체 인사 오류' },
              { path: 'description', message: '서버: 설명 오류' },
              { path: 'name', message: '서버: 이름 오류' },
            ])
          : undefined,
    });
    await user.type(textbox('이름'), '예시');
    for (const index of [1, 2, 3]) {
      await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));
      setValue(`대체 인사 ${String(index)}`, `인사 ${String(index)}`);
    }

    await user.click(saveButton());

    await screen.findByText('서버: 이름 오류');
    const expectInvalid = (label: string, message: string) => {
      const field = textbox(label);
      expect(field.getAttribute('aria-invalid'), `${label} aria-invalid`).toBe('true');
      const first = describedByIds(field)[0];
      expect(document.getElementById(first ?? '')?.textContent, `${label} 오류 연결`).toBe(message);
    };
    expectInvalid('이름', '서버: 이름 오류');
    expectInvalid('설명', '서버: 설명 오류');
    expectInvalid('대체 인사 3', '서버: 세 번째 대체 인사 오류');
    expect(textbox('대체 인사 1').getAttribute('aria-invalid')).toBeNull();
    expect(textbox('대체 인사 2').getAttribute('aria-invalid')).toBeNull();
    // DOM 순서상 이름이 첫 번째
    expect(document.activeElement).toBe(textbox('이름'));
    expect(api.mutations()).toHaveLength(1);
    // 입력은 그대로 남는다
    expect(textbox('대체 인사 2')).toHaveProperty('value', '인사 2');

    // 고친 필드의 오류만 지워진다 (aria-invalid 해제)
    await user.type(textbox('설명'), '고침');
    expect(textbox('설명').getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByText('서버: 설명 오류')).toBeNull();
    expect(textbox('이름').getAttribute('aria-invalid')).toBe('true');
    expect(textbox('대체 인사 3').getAttribute('aria-invalid')).toBe('true');
  });

  it('닫힌 "고급" 안의 필드 오류는 고급을 열고 그 입력에 포커스한다', async () => {
    const user = userEvent.setup();
    await openNew([], {
      intercept: (request) =>
        request.method === 'POST'
          ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: 'systemPrompt', message: '서버: 시스템 프롬프트 오류' }])
          : undefined,
    });
    await user.type(textbox('이름'), '예시');
    expect(detailsElement().open).toBe(false);

    await user.click(saveButton());

    await screen.findByText('서버: 시스템 프롬프트 오류');
    expect(detailsElement().open).toBe(true);
    const field = screen.getByLabelText('시스템 프롬프트');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field);
  });

  it('목록 전체 오류(alternateGreetings)는 목록 안내에 보이고 포커스되며, 항목을 추가/삭제하면 사라진다', async () => {
    const user = userEvent.setup();
    await openNew([], {
      intercept: (request) =>
        request.method === 'POST'
          ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [
              { path: 'alternateGreetings', message: '대체 인사는 최대 20개까지 추가할 수 있습니다.' },
            ])
          : undefined,
    });
    await user.type(textbox('이름'), '예시');
    await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));
    setValue('대체 인사 1', '인사');

    await user.click(saveButton());

    const message = await screen.findByText('대체 인사는 최대 20개까지 추가할 수 있습니다.');
    const group = screen.getByRole('group', { name: '대체 인사' });
    expect(describedByIds(group)).toContain(message.id);
    expect(document.activeElement).toBe(message);

    await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));
    expect(screen.queryByText('대체 인사는 최대 20개까지 추가할 수 있습니다.')).toBeNull();
  });

  it('특정 필드에 대응하지 않는 서버 검증 오류(루트 경로)는 폼 전체 오류 안내로 보여준다', async () => {
    const user = userEvent.setup();
    await openNew([], {
      intercept: (request) =>
        request.method === 'POST'
          ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: '', message: 'Unrecognized key' }])
          : undefined,
    });
    await user.type(textbox('이름'), '예시');

    await user.click(saveButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('저장하지 못했습니다. 잠시 후 다시 시도하세요.');
    expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
  });
});

describe('목록 편집기: 대체 인사/예시 대화 (AC22)', () => {
  it('"대체 인사 추가"는 새 항목("대체 인사 1")을 만들고 그 입력에 포커스한다. 항목마다 글자 수와 삭제 버튼이 있다', async () => {
    const user = userEvent.setup();
    await openNew();

    await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));

    const first = textbox('대체 인사 1');
    await waitFor(() => {
      expect(document.activeElement).toBe(first);
    });
    expect(screen.getByRole('button', { name: '대체 인사 1 삭제' }).textContent).toBe('삭제');
    expect(describedByIds(first).map((id) => document.getElementById(id)?.textContent)).toContain('0/10000');

    await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));
    expect(textbox('대체 인사 2')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(textbox('대체 인사 2'));
    });
  });

  it('예시 대화 목록에는 {{user}}:/{{char}}: 안내가 있고 대체 인사와 독립적으로 동작한다', async () => {
    const user = userEvent.setup();
    await openNew();
    const group = screen.getByRole('group', { name: '예시 대화' });

    expect(within(group).getByText(/\{\{user\}\}:.*\{\{char\}\}:/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '예시 대화 추가' }));

    expect(textbox('예시 대화 1')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: '대체 인사 1' })).toBeNull();
  });

  it('삭제하면 번호가 다시 매겨지고 포커스는 다음 항목 -> 이전 항목 -> 추가 버튼 순으로 옮겨진다', async () => {
    const user = userEvent.setup();
    await openNew();
    for (const index of [1, 2, 3]) {
      await user.click(screen.getByRole('button', { name: '대체 인사 추가' }));
      setValue(`대체 인사 ${String(index)}`, `인사 ${String(index)}`);
    }

    // 가운데(2) 삭제: 다음 항목(원래 3, 이제 2)으로
    await user.click(screen.getByRole('button', { name: '대체 인사 2 삭제' }));
    expect(screen.queryByRole('textbox', { name: '대체 인사 3' })).toBeNull();
    expect(textbox('대체 인사 1')).toHaveProperty('value', '인사 1');
    expect(textbox('대체 인사 2')).toHaveProperty('value', '인사 3');
    await waitFor(() => {
      expect(document.activeElement).toBe(textbox('대체 인사 2'));
    });

    // 마지막(2) 삭제: 이전 항목(1)으로
    await user.click(screen.getByRole('button', { name: '대체 인사 2 삭제' }));
    expect(screen.queryByRole('textbox', { name: '대체 인사 2' })).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(textbox('대체 인사 1'));
    });

    // 남은 하나를 삭제: 추가 버튼으로
    await user.click(screen.getByRole('button', { name: '대체 인사 1 삭제' }));
    expect(screen.queryByRole('textbox', { name: '대체 인사 1' })).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '대체 인사 추가' }));
    });
  });

  it('대체 인사는 20개까지: 한도에서 추가 버튼이 aria-disabled이고 이유를 설명하며 더 늘어나지 않는다. 하나 지우면 다시 가능하다', async () => {
    await openNew();
    const addButton = () => screen.getByRole('button', { name: '대체 인사 추가' });
    const count = () => screen.queryAllByRole('textbox', { name: /^대체 인사 \d+$/ }).length;
    for (let index = 0; index < 19; index += 1) {
      fireEvent.click(addButton());
    }
    expect(count()).toBe(19);
    expect(addButton().getAttribute('aria-disabled')).toBeNull();
    expect(addButton().getAttribute('aria-describedby')).toBeNull();

    fireEvent.click(addButton());

    expect(count()).toBe(20);
    expect(addButton().getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(addButton().getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toBe('최대 20개까지 추가할 수 있습니다.');
    // aria-disabled라 포커스는 받을 수 있지만 누르면 아무 일도 없다
    fireEvent.click(addButton());
    expect(count()).toBe(20);

    fireEvent.click(screen.getByRole('button', { name: '대체 인사 20 삭제' }));
    expect(count()).toBe(19);
    expect(addButton().getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByText('최대 20개까지 추가할 수 있습니다.')).toBeNull();
  });

  it('예시 대화는 30개까지이다', async () => {
    await openNew();
    const addButton = () => screen.getByRole('button', { name: '예시 대화 추가' });
    for (let index = 0; index < 30; index += 1) {
      fireEvent.click(addButton());
    }
    fireEvent.click(addButton());

    expect(screen.queryAllByRole('textbox', { name: /^예시 대화 \d+$/ })).toHaveLength(30);
    expect(addButton().getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(addButton().getAttribute('aria-describedby') ?? '')?.textContent).toBe('최대 30개까지 추가할 수 있습니다.');
    // 대체 인사 쪽은 영향을 받지 않는다
    expect(screen.getByRole('button', { name: '대체 인사 추가' }).getAttribute('aria-disabled')).toBeNull();
  });
});

describe('편집 화면: 불러오기 (AC24 + 빈 폼 금지)', () => {
  it('데이터가 오기 전에는 "불러오는 중…"만 보여주고 빈 폼/저장 버튼을 그리지 않는다. 도착하면 기존 값이 채워진다', async () => {
    const pending = deferred<Response>();
    const character = makeCharacter({ name: '불러올 캐릭터', currentVersion: { description: '기존 설명' } });
    const api = stubCharacterApi([character], {
      intercept: (request) => (request.method === 'GET' ? pending.promise : undefined),
    });
    await renderAppAt(`/characters/${character.id}/edit`);

    expect(screen.getByText('불러오는 중…')).toBeTruthy();
    const main = within(screen.getByRole('main'));
    expect(main.queryByRole('textbox')).toBeNull();
    expect(main.queryByRole('radio')).toBeNull();
    expect(main.queryByRole('button', { name: '저장' })).toBeNull();
    expect(main.queryByRole('form')).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: '캐릭터 만들기' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: /편집$/ })).toBeNull();
    expect(api.calls()).toEqual([`GET /api/characters/${character.id}`]);

    pending.resolve(jsonResponse(character));

    expect(await screen.findByRole('heading', { level: 2, name: '‘불러올 캐릭터’ 편집' })).toBeTruthy();
    expect(textbox('이름')).toHaveProperty('value', '불러올 캐릭터');
    expect(textbox('설명')).toHaveProperty('value', '기존 설명');
    expect(screen.queryByText('불러오는 중…')).toBeNull();
  });

  it('모든 필드(목록, 언어, 고급 포함)를 서버 값으로 채우고, 저장 버튼은 변경 전까지 비활성이다', async () => {
    const { character } = await openEdit({
      name: '전체 예시',
      currentVersion: {
        lang: 'en',
        description: '설명 값',
        personality: '성격 값',
        scenario: '시나리오 값',
        greeting: '첫 인사 값',
        alternateGreetings: ['대체 하나', '대체 둘'],
        exampleDialogs: ['예시 하나'],
        systemPrompt: '시스템 값',
        postHistoryInstructions: '지시 값',
      },
    });

    expect(textbox('이름')).toHaveProperty('value', character.name);
    expect(textbox('설명')).toHaveProperty('value', '설명 값');
    expect(textbox('성격')).toHaveProperty('value', '성격 값');
    expect(textbox('시나리오')).toHaveProperty('value', '시나리오 값');
    expect(textbox('첫 인사')).toHaveProperty('value', '첫 인사 값');
    expect(textbox('대체 인사 1')).toHaveProperty('value', '대체 하나');
    expect(textbox('대체 인사 2')).toHaveProperty('value', '대체 둘');
    expect(textbox('예시 대화 1')).toHaveProperty('value', '예시 하나');
    expect(screen.getByLabelText('시스템 프롬프트')).toHaveProperty('value', '시스템 값');
    expect(screen.getByLabelText('대화 기록 뒤 지시')).toHaveProperty('value', '지시 값');
    expect(screen.getByRole('radio', { name: 'English' })).toHaveProperty('checked', true);
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByRole('link', { name: '취소' }).getAttribute('href')).toBe(`/characters/${character.id}`);
  });

  it('바꾸면 저장 버튼이 켜지고, 원래대로 돌리면 다시 꺼진다. 이름 앞뒤 공백만 바꾼 것은 변경이 아니다', async () => {
    const user = userEvent.setup();
    await openEdit();

    await user.type(textbox('설명'), '추가');
    expect(saveButton().disabled).toBe(false);
    setValue('설명', '기존 설명');
    expect(saveButton().disabled).toBe(true);

    setValue('이름', '  예시 캐릭터  ');
    expect(saveButton().disabled).toBe(true);
    setValue('이름', '예시 캐릭터 2');
    expect(saveButton().disabled).toBe(false);
  });

  it('API가 404이면 전역 404가 아니라 "캐릭터를 찾을 수 없습니다"와 "홈으로 이동"을 보여주고 폼은 그리지 않는다', async () => {
    const api = stubCharacterApi();
    await renderAppAt('/characters/123e4567-e89b-42d3-a456-426614174000/edit');

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터를 찾을 수 없습니다' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '홈으로 이동' }).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(api.calls()).toHaveLength(1);
  });

  it('조회가 실패하면 오류와 "다시 시도"를 보여주고(폼 없음), 누르면 다시 불러와 폼을 그린다', async () => {
    const user = userEvent.setup();
    let failing = true;
    const character = makeCharacter({ name: '재시도 캐릭터' });
    const api = stubCharacterApi([character], {
      intercept: () => (failing ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    await renderAppAt(`/characters/${character.id}/edit`);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('캐릭터를 불러오지 못했습니다.')).toBeTruthy();
    expect(within(screen.getByRole('main')).queryByRole('textbox')).toBeNull();
    expect(api.calls()).toHaveLength(FAILED_LOAD_ATTEMPTS);

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('heading', { level: 2, name: '‘재시도 캐릭터’ 편집' })).toBeTruthy();
    // 처음 실패(재시도 3회 포함 4번) 뒤 다시 시도 한 번
    expect(api.calls()).toHaveLength(FAILED_LOAD_ATTEMPTS + 1);
  });
});

describe('편집 화면: 저장 흐름 (Q2a)', () => {
  it('내용만 바꾸면 baseVersionNo(현재 버전)와 전체 내용으로 버전만 발행하고(이름 PATCH 없음) 상세로 이동해 알린다', async () => {
    const user = userEvent.setup();
    const { api, character, router } = await openEdit({
      currentVersion: { versionNo: 3, alternateGreetings: ['기존 대체'], lang: 'ja', systemPrompt: '기존 시스템' },
    });
    await user.type(textbox('설명'), ' 수정');

    await user.click(saveButton());

    const heading = await screen.findByRole('heading', { level: 2, name: '예시 캐릭터' });
    const mutations = api.mutations();
    expect(mutations.map(summary)).toEqual([`POST /api/characters/${character.id}/versions`]);
    expect(bodyOf(mutations[0])).toEqual({
      baseVersionNo: 3,
      description: '기존 설명 수정',
      personality: '',
      scenario: '',
      greeting: '기존 인사',
      alternateGreetings: ['기존 대체'],
      exampleDialogs: [],
      systemPrompt: '기존 시스템',
      postHistoryInstructions: '',
      lang: 'ja',
    });
    expect(router.state.location.pathname).toBe(`/characters/${character.id}`);
    expect(await screen.findByText('버전 4', { exact: false })).toBeTruthy();
    expect(await screen.findByText('저장했습니다')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });

  it('이름만 바꾸면 PATCH {name} 하나만 보낸다 (버전 발행 없음)', async () => {
    const user = userEvent.setup();
    const { api, character } = await openEdit();
    setValue('이름', '');
    await user.type(textbox('이름'), '바뀐 이름');

    await user.click(saveButton());

    await screen.findByRole('heading', { level: 2, name: '바뀐 이름' });
    const mutations = api.mutations();
    expect(mutations.map(summary)).toEqual([`PATCH /api/characters/${character.id}`]);
    expect(bodyOf(mutations[0])).toEqual({ name: '바뀐 이름' });
    expect(api.state[0]?.currentVersion.versionNo).toBe(3);
  });

  it('내용과 이름을 모두 바꾸면 버전 발행(baseVersionNo 포함) 다음에 PATCH 순서로 보낸다', async () => {
    const user = userEvent.setup();
    const { api, character } = await openEdit();
    await user.type(textbox('설명'), ' 수정');
    setValue('이름', '둘 다 바꿈');

    await user.click(saveButton());

    await screen.findByRole('heading', { level: 2, name: '둘 다 바꿈' });
    const mutations = api.mutations();
    expect(mutations.map(summary)).toEqual([`POST /api/characters/${character.id}/versions`, `PATCH /api/characters/${character.id}`]);
    expect(bodyOf(mutations[0])['baseVersionNo']).toBe(3);
    expect(bodyOf(mutations[0])).not.toHaveProperty('name');
    expect(bodyOf(mutations[1])).toEqual({ name: '둘 다 바꿈' });
    expect(api.state[0]?.currentVersion.versionNo).toBe(4);
    expect(api.state[0]?.name).toBe('둘 다 바꿈');
  });

  it('발행은 성공했지만 이름 PATCH가 실패하면 안내하고 머무르며, 다시 저장하면 PATCH만 다시 보낸다', async () => {
    const user = userEvent.setup();
    let patchCalls = 0;
    const { api, character } = await openEdit(
      {},
      {
        intercept: (request) => {
          if (request.method !== 'PATCH') {
            return undefined;
          }
          patchCalls += 1;
          return patchCalls === 1 ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined;
        },
      },
    );
    await user.type(textbox('설명'), ' 수정');
    setValue('이름', '새 이름');

    await user.click(saveButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('내용은 저장했지만 이름을 바꾸지 못했습니다.');
    expect(screen.getByRole('heading', { level: 2, name: '‘예시 캐릭터’ 편집' })).toBeTruthy();
    expect(textbox('이름')).toHaveProperty('value', '새 이름');
    expect(textbox('설명')).toHaveProperty('value', '기존 설명 수정');
    expect(api.mutations().map(summary)).toEqual([`POST /api/characters/${character.id}/versions`, `PATCH /api/characters/${character.id}`]);
    // 저장 버튼은 이름 변경이 남아 있어 계속 켜져 있다
    expect(saveButton().disabled).toBe(false);

    await user.click(saveButton());

    await screen.findByRole('heading', { level: 2, name: '새 이름' });
    expect(api.mutations().map(summary)).toEqual([
      `POST /api/characters/${character.id}/versions`,
      `PATCH /api/characters/${character.id}`,
      `PATCH /api/characters/${character.id}`,
    ]);
    expect(api.state[0]?.currentVersion.versionNo).toBe(4);
  });

  it('발행 뒤 이름 PATCH가 400이면 이름 필드에 오류를 붙이고 같은 안내를 보여준다', async () => {
    const user = userEvent.setup();
    await openEdit(
      {},
      {
        intercept: (request) =>
          request.method === 'PATCH'
            ? apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: 'name', message: '서버: 이름을 사용할 수 없습니다.' }])
            : undefined,
      },
    );
    await user.type(textbox('설명'), ' 수정');
    setValue('이름', '거부될 이름');

    await user.click(saveButton());

    expect((await screen.findByRole('alert')).textContent).toBe('내용은 저장했지만 이름을 바꾸지 못했습니다.');
    expect(textbox('이름').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('서버: 이름을 사용할 수 없습니다.')).toBeTruthy();
    expect(document.activeElement).toBe(textbox('이름'));
  });

  it('저장 중에는 aria-disabled/aria-busy이고 요청 하나뿐이며 포커스를 유지한다 (AC19)', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const { api, character } = await openEdit({}, { intercept: (request) => (request.method === 'POST' ? pending.promise : undefined) });
    await user.type(textbox('설명'), ' 수정');
    const button = saveButton();

    await user.click(button);
    await user.click(button);
    await user.dblClick(button);

    const busy = asButton(await screen.findByRole('button', { name: '저장 중…' }));
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.disabled).toBe(false);
    expect(document.activeElement).toBe(busy);
    expect(api.mutations()).toHaveLength(1);

    pending.resolve(jsonResponse({ ...character, currentVersion: { ...character.currentVersion, versionNo: 4 } }, 201));
    await screen.findByRole('heading', { level: 2, name: '예시 캐릭터' });
    expect(api.mutations()).toHaveLength(1);
  });

  it('로컬 검증에 걸리면(이름 비움) 요청하지 않고 이름 오류를 보여준다', async () => {
    const { api } = await openEdit();
    setValue('이름', '   ');
    setValue('설명', '바뀜');

    fireEvent.submit(screen.getByRole('form', { name: '‘예시 캐릭터’ 편집' }));

    expect(await screen.findByText('이름을 입력하세요.')).toBeTruthy();
    expect(api.mutations()).toEqual([]);
  });
});

describe('편집 충돌 409 (AC20)', () => {
  async function conflict(options: CharacterApiOptions = {}) {
    const user = userEvent.setup();
    const opened = await openEdit({ currentVersion: { versionNo: 1, description: '기존 설명' } }, options);
    opened.api.publishElsewhere(opened.character.id);
    await user.type(textbox('설명'), ' 내가 쓴 내용');
    setValue('성격', '내가 쓴 성격');
    await user.click(saveButton());
    const alert = await screen.findByRole('alert');
    return { user, ...opened, alert };
  }

  it('다른 곳에서 먼저 저장되면 한국어 안내를 보이고 입력은 그대로 두며 이동하지 않는다', async () => {
    const { api, character, alert, router } = await conflict();

    expect(within(alert).getByText('다른 곳에서 이 캐릭터가 먼저 저장되었습니다. 입력한 내용은 그대로 있습니다.')).toBeTruthy();
    expect(within(alert).getByRole('button', { name: '최신 버전 불러오기' })).toBeTruthy();
    expect(textbox('설명')).toHaveProperty('value', '기존 설명 내가 쓴 내용');
    expect(textbox('성격')).toHaveProperty('value', '내가 쓴 성격');
    expect(router.state.location.pathname).toBe(`/characters/${character.id}/edit`);
    expect(api.mutations().map(summary)).toEqual([`POST /api/characters/${character.id}/versions`]);
    expect(bodyOf(api.mutations()[0])['baseVersionNo']).toBe(1);
    expect(saveButton().getAttribute('aria-busy')).toBe('false');
    // 서버에는 다른 곳의 내용이 그대로 있다
    expect(api.state[0]?.currentVersion.description).toBe('다른 곳에서 저장한 설명');
  });

  it('"최신 버전 불러오기"는 확인 대화상자를 거치고, 취소하면 입력이 그대로이며 대화상자를 연 버튼으로 포커스가 돌아간다', async () => {
    const { user, alert } = await conflict();
    const trigger = within(alert).getByRole('button', { name: '최신 버전 불러오기' });

    await user.click(trigger);

    const dialog = screen.getByRole('dialog', { name: '최신 버전 불러오기' });
    expect(within(dialog).getByText('지금 입력한 내용을 버리고 최신 버전을 불러올까요?')).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '취소' }));

    await user.click(within(dialog).getByRole('button', { name: '취소' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(textbox('설명')).toHaveProperty('value', '기존 설명 내가 쓴 내용');
    expect(screen.getByRole('alert')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  it('확인하면 최신 버전으로 폼을 초기화하고 안내/오류를 지우며 제목으로 포커스를 옮긴다. 다음 저장은 새 baseVersionNo를 쓴다', async () => {
    const { user, api, character } = await conflict();

    await user.click(screen.getByRole('button', { name: '최신 버전 불러오기' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '불러오기' }));

    expect(await screen.findByText('최신 버전을 불러왔습니다')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(textbox('설명')).toHaveProperty('value', '다른 곳에서 저장한 설명');
    expect(textbox('성격')).toHaveProperty('value', '');
    expect(saveButton().disabled).toBe(true);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: '‘예시 캐릭터’ 편집' }));
    });

    await user.type(textbox('설명'), ' 이어서');
    await user.click(saveButton());

    await screen.findByRole('heading', { level: 2, name: '예시 캐릭터' });
    const posts = api.mutations();
    expect(posts.map(summary)).toEqual([`POST /api/characters/${character.id}/versions`, `POST /api/characters/${character.id}/versions`]);
    expect(bodyOf(posts[1])['baseVersionNo']).toBe(2);
    expect(bodyOf(posts[1])['description']).toBe('다른 곳에서 저장한 설명 이어서');
  });

  it('최신 버전을 불러오지 못하면 대화상자 안에 오류를 보이고 입력은 그대로이다. 다시 눌러 성공할 수 있다', async () => {
    let failing = false;
    const { user } = await conflict({
      intercept: (request) => (request.method === 'GET' && failing ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    failing = true;

    await user.click(screen.getByRole('button', { name: '최신 버전 불러오기' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '불러오기' }));

    expect((await within(dialog).findByRole('alert')).textContent).toBe('최신 버전을 불러오지 못했습니다. 잠시 후 다시 시도하세요.');
    expect(textbox('설명')).toHaveProperty('value', '기존 설명 내가 쓴 내용');
    expect(screen.getByRole('dialog')).toBe(dialog);

    failing = false;
    await user.click(within(dialog).getByRole('button', { name: '불러오기' }));

    expect(await screen.findByText('최신 버전을 불러왔습니다')).toBeTruthy();
    expect(textbox('설명')).toHaveProperty('value', '다른 곳에서 저장한 설명');
  });

  it('최신 버전을 불러오는 중 캐릭터가 삭제되었으면 대화상자를 닫고 "이 캐릭터는 삭제되었습니다."를 보인다', async () => {
    const { user, api, character } = await conflict();
    api.deleteElsewhere(character.id);

    await user.click(screen.getByRole('button', { name: '최신 버전 불러오기' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '불러오기' }));

    expect(await screen.findByText('이 캐릭터는 삭제되었습니다.')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(textbox('설명')).toHaveProperty('value', '기존 설명 내가 쓴 내용');
  });

  it('백그라운드 재조회로 캐시가 새 버전이 되어도 baseVersionNo는 편집을 시작한 버전이라 409가 난다 (조용히 덮어쓰지 않는다)', async () => {
    const user = userEvent.setup();
    const { api, character, queryClient } = await openEdit({ currentVersion: { versionNo: 1, description: '기존 설명' } });
    api.publishElsewhere(character.id);
    await queryClient.refetchQueries({ queryKey: ['characters', character.id] });
    await user.type(textbox('설명'), ' 내용');

    await user.click(saveButton());

    expect(await screen.findByText('다른 곳에서 이 캐릭터가 먼저 저장되었습니다. 입력한 내용은 그대로 있습니다.')).toBeTruthy();
    expect(bodyOf(api.mutations()[0])['baseVersionNo']).toBe(1);
    expect(textbox('설명')).toHaveProperty('value', '기존 설명 내용');
  });
});

describe('저장 시 404 (삭제된 캐릭터)', () => {
  it('내용 저장(버전 발행)이 404이면 "이 캐릭터는 삭제되었습니다."와 홈 링크를 보이고 입력은 그대로이다', async () => {
    const user = userEvent.setup();
    const { api, character } = await openEdit();
    api.deleteElsewhere(character.id);
    await user.type(textbox('설명'), ' 수정');

    await user.click(saveButton());

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('이 캐릭터는 삭제되었습니다.')).toBeTruthy();
    expect(within(alert).getByRole('link', { name: '홈으로 이동' }).getAttribute('href')).toBe('/');
    expect(textbox('설명')).toHaveProperty('value', '기존 설명 수정');
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
  });

  it('이름만 바꾼 저장(PATCH)이 404여도 같은 안내이다', async () => {
    const user = userEvent.setup();
    const { api, character } = await openEdit();
    api.deleteElsewhere(character.id);
    setValue('이름', '바뀐 이름');

    await user.click(saveButton());

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('이 캐릭터는 삭제되었습니다.')).toBeTruthy();
    expect(api.mutations().map(summary)).toEqual([`PATCH /api/characters/${character.id}`]);
  });

  it('홈 링크를 누르면 변경 사항이 남아 있어도 저장하지 않은 변경 대화상자 없이 곧바로 홈으로 이동한다', async () => {
    const user = userEvent.setup();
    const { api, character, router } = await openEdit();
    api.deleteElsewhere(character.id);
    await user.type(textbox('설명'), ' 수정');
    await user.click(saveButton());
    await screen.findByText('이 캐릭터는 삭제되었습니다.');
    expect(textbox('설명')).toHaveProperty('value', '기존 설명 수정');

    await user.click(screen.getByRole('link', { name: '홈으로 이동' }));

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '저장하지 않은 변경 사항' })).toBeNull();
  });
});
