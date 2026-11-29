import { CharacterIdSchema, PersonaIdSchema } from '@lcc/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  apiErrorResponse,
  deferred,
  jsonResponse,
  makeCharacter,
  makeSession,
  makeSessionMessage,
  makeSessionSummary,
  renderAppAt,
  stubAppApi,
} from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 대화 목록 (AC28): 홈 "최근 대화"(limit 20)와 캐릭터 상세 "이 캐릭터와의 대화"(?characterId=)의
// 불러오는 중 / 오류 + 다시 시도 / 빈 상태 / 항목(제목 또는 기본 제목, 캐릭터 이름, 미리보기, <time>)

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

const HOME_SESSIONS_CALL = 'GET /api/sessions?limit=20';
const koFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

function homeSection(): HTMLElement {
  return screen.getByRole('region', { name: '최근 대화' });
}

describe('홈 "최근 대화": 상태', () => {
  it('불러오는 동안 "불러오는 중…"만 보여주고, 끝나면 목록으로 바뀐다', async () => {
    const pending = deferred<Response>();
    stubAppApi([], { interceptApi: (request) => (request.path === '/api/sessions?limit=20' ? pending.promise : undefined) });
    await renderAppAt('/');

    expect(within(homeSection()).getByText('불러오는 중…')).toBeTruthy();
    expect(within(homeSection()).queryByText('아직 대화가 없습니다.')).toBeNull();
    expect(within(homeSection()).queryByRole('alert')).toBeNull();

    pending.resolve(jsonResponse({ items: [makeSessionSummary({ title: '도착한 대화' })] }));
    expect(await within(homeSection()).findByRole('link', { name: '도착한 대화' })).toBeTruthy();
    expect(within(homeSection()).queryByText('불러오는 중…')).toBeNull();
  });

  it('대화가 없으면 "아직 대화가 없습니다." 빈 상태를 보여주고 목록(ul)은 없다', async () => {
    stubAppApi();
    await renderAppAt('/');

    expect(await within(homeSection()).findByText('아직 대화가 없습니다.')).toBeTruthy();
    expect(within(homeSection()).queryByRole('list')).toBeNull();
    expect(within(homeSection()).queryByRole('alert')).toBeNull();
  });

  it('조회가 실패하면 role=alert 오류와 "다시 시도"를 보여주고, 누르면 같은 요청을 다시 보내 목록을 보여준다', async () => {
    const user = userEvent.setup();
    let failing = true;
    const api = stubAppApi([], {
      sessions: [makeSession({ title: '다시 불러온 대화' })],
      interceptApi: (request) =>
        failing && request.path === '/api/sessions?limit=20' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined,
    });
    await renderAppAt('/');

    const alert = await within(homeSection()).findByRole('alert');
    expect(within(alert).getByText('대화 목록을 불러오지 못했습니다.')).toBeTruthy();
    expect(within(homeSection()).queryByText('아직 대화가 없습니다.')).toBeNull();
    // 캐릭터 섹션은 영향을 받지 않는다
    expect(screen.getByRole('region', { name: '캐릭터' })).toBeTruthy();

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

    expect(await within(homeSection()).findByRole('link', { name: '다시 불러온 대화' })).toBeTruthy();
    expect(within(homeSection()).queryByRole('alert')).toBeNull();
    expect(api.calls().filter((call) => call === HOME_SESSIONS_CALL)).toHaveLength(2);
    expect(api.calls().filter((call) => call === 'GET /api/characters')).toHaveLength(1);
  });

  it('다시 시도를 누르면 오류 대신 로딩 표시로 바뀌고 요청은 하나만 보낸다', async () => {
    const user = userEvent.setup();
    const retry = deferred<Response>();
    let calls = 0;
    const api = stubAppApi([], {
      interceptApi: (request) => {
        if (request.path !== '/api/sessions?limit=20') {
          return undefined;
        }
        calls += 1;
        return calls === 1 ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : retry.promise;
      },
    });
    await renderAppAt('/');
    await user.click(await within(homeSection()).findByRole('button', { name: '다시 시도' }));

    expect(await within(homeSection()).findByText('불러오는 중…')).toBeTruthy();
    expect(api.calls().filter((call) => call === HOME_SESSIONS_CALL)).toHaveLength(2);
    retry.resolve(jsonResponse({ items: [] }));
    expect(await within(homeSection()).findByText('아직 대화가 없습니다.')).toBeTruthy();
    expect(api.calls().filter((call) => call === HOME_SESSIONS_CALL)).toHaveLength(2);
  });

  it('형식이 다른 응답도 같은 오류 안내이다', async () => {
    stubAppApi([], { interceptApi: (request) => (request.path === '/api/sessions?limit=20' ? jsonResponse({ items: [{ id: 'not-a-uuid' }] }) : undefined) });
    await renderAppAt('/');

    const alert = await within(homeSection()).findByRole('alert');
    expect(within(alert).getByText('대화 목록을 불러오지 못했습니다.')).toBeTruthy();
  });
});

describe('홈 "최근 대화": 항목', () => {
  it('항목마다 제목 링크, 캐릭터 이름, <time>, 미리보기를 서버가 준 순서대로 보여준다', async () => {
    const first = makeSessionSummary({
      title: '첫 번째 대화',
      character: { name: '예시 하나' },
      lastActiveAt: '2026-03-05T06:07:08.000Z',
      lastMessagePreview: '첫 번째 미리보기',
    });
    const second = makeSessionSummary({
      title: '두 번째 대화',
      character: { name: '예시 둘' },
      lastActiveAt: '2026-03-04T06:07:08.000Z',
      lastMessagePreview: null,
    });
    const api = stubAppApi([], {
      interceptApi: (request) => (request.path === '/api/sessions?limit=20' ? jsonResponse({ items: [first, second] }) : undefined),
    });
    await renderAppAt('/');

    const list = await within(homeSection()).findByRole('list', { name: '최근 대화' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    const firstItem = within(items[0] ?? document.body);
    expect(firstItem.getByRole('link', { name: '첫 번째 대화' }).getAttribute('href')).toBe(`/sessions/${first.id}`);
    expect(firstItem.getByText('예시 하나')).toBeTruthy();
    const time = firstItem.getByText(koFormat.format(new Date(first.lastActiveAt)));
    expect(time.tagName).toBe('TIME');
    expect(time.getAttribute('datetime')).toBe(first.lastActiveAt);
    expect(firstItem.getByText('첫 번째 미리보기')).toBeTruthy();
    const secondItem = within(items[1] ?? document.body);
    expect(secondItem.getByRole('link', { name: '두 번째 대화' }).getAttribute('href')).toBe(`/sessions/${second.id}`);
    expect(secondItem.getByText('예시 둘')).toBeTruthy();
    // 메시지가 없으면 미리보기 문단이 없다: 항목 안의 문단은 제목, 캐릭터/시각 두 개뿐이다
    expect(items[1]?.querySelectorAll('p')).toHaveLength(2);
    expect(api.calls()).toContain(HOME_SESSIONS_CALL);
  });

  it('제목이 비어 있으면 "<캐릭터 이름> · <생성 시각>" 기본 제목을 링크 이름으로 쓴다', async () => {
    const summary = makeSessionSummary({ title: '', character: { name: '기본 제목 예시' }, createdAt: '2026-02-03T04:05:06.000Z' });
    stubAppApi([], { interceptApi: (request) => (request.path === '/api/sessions?limit=20' ? jsonResponse({ items: [summary] }) : undefined) });
    await renderAppAt('/');

    const link = await within(homeSection()).findByRole('link', { name: `기본 제목 예시 · ${koFormat.format(new Date(summary.createdAt))}` });
    expect(link.getAttribute('href')).toBe(`/sessions/${summary.id}`);
  });

  it('미리보기는 {{char}}/{{user}}를 치환한 뒤 120자(코드 포인트)로 자르고 "…"을 붙인다', async () => {
    const personaId = PersonaIdSchema.parse(globalThis.crypto.randomUUID());
    const summary = makeSessionSummary({
      title: '미리보기 예시',
      character: { name: '봄이' },
      persona: { id: personaId, name: '여름' },
      lastMessagePreview: `{{CHAR}}: 안녕 {{user}}${'가'.repeat(200)}`,
    });
    stubAppApi([], { interceptApi: (request) => (request.path === '/api/sessions?limit=20' ? jsonResponse({ items: [summary] }) : undefined) });
    await renderAppAt('/');

    const item = (await within(homeSection()).findByRole('link', { name: '미리보기 예시' })).closest('li');
    const expectedHead = '봄이: 안녕 여름';
    const expected = `${expectedHead}${'가'.repeat(120 - Array.from(expectedHead).length)}…`;
    expect(within(item ?? document.body).getByText(expected)).toBeTruthy();
    expect(within(item ?? document.body).queryByText(/\{\{/)).toBeNull();
  });

  it('페르소나가 없으면 {{user}}는 고정 버전 언어에 따라 ko면 "사용자", en이면 "User"이다', async () => {
    const ko = makeSessionSummary({ title: '한국어 대화', persona: null, characterVersion: { lang: 'ko' }, lastMessagePreview: '{{user}}님 환영합니다' });
    const en = makeSessionSummary({ title: '영어 대화', persona: null, characterVersion: { lang: 'en' }, lastMessagePreview: 'Welcome {{user}}' });
    stubAppApi([], { interceptApi: (request) => (request.path === '/api/sessions?limit=20' ? jsonResponse({ items: [ko, en] }) : undefined) });
    await renderAppAt('/');

    expect(await within(homeSection()).findByText('사용자님 환영합니다')).toBeTruthy();
    expect(within(homeSection()).getByText('Welcome User')).toBeTruthy();
  });

  it('120자 이하의 치환 결과는 생략 표시 없이 그대로 보여준다 (경계)', async () => {
    const preview = '나'.repeat(120);
    const summary = makeSessionSummary({ title: '경계 예시', lastMessagePreview: preview });
    stubAppApi([], { interceptApi: (request) => (request.path === '/api/sessions?limit=20' ? jsonResponse({ items: [summary] }) : undefined) });
    await renderAppAt('/');

    expect(await within(homeSection()).findByText(preview)).toBeTruthy();
  });

  it('제목, 캐릭터 이름, 미리보기는 HTML이 아니라 텍스트로만 그리고, 미리보기의 줄바꿈은 유지한다', async () => {
    const summary = makeSessionSummary({
      title: '<b>굵은</b> 제목',
      character: { name: '<i>기울임</i> 이름' },
      lastMessagePreview: '<img src="x" onerror="alert(1)">\n둘째 줄',
    });
    stubAppApi([], { interceptApi: (request) => (request.path === '/api/sessions?limit=20' ? jsonResponse({ items: [summary] }) : undefined) });
    await renderAppAt('/');

    const link = await within(homeSection()).findByRole('link', { name: '<b>굵은</b> 제목' });
    const section = homeSection();
    expect(section.querySelector('b')).toBeNull();
    expect(section.querySelector('i')).toBeNull();
    expect(section.querySelector('img')).toBeNull();
    expect(within(section).getByText('<i>기울임</i> 이름')).toBeTruthy();
    const preview = within(section).getByText(/둘째 줄/);
    expect(preview.textContent).toBe('<img src="x" onerror="alert(1)">\n둘째 줄');
    expect(preview.className).toContain('whitespace-pre-line');
    expect(link.closest('li')).not.toBeNull();
  });

  it('제목 링크를 누르면 대화 화면으로 이동한다', async () => {
    const user = userEvent.setup();
    const session = makeSession({ title: '이동 예시 대화' });
    stubAppApi([], { sessions: [session] });
    const { router } = await renderAppAt('/');

    await user.click(await within(homeSection()).findByRole('link', { name: '이동 예시 대화' }));

    expect(await screen.findByRole('heading', { level: 2, name: '이동 예시 대화' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/sessions/${session.id}`);
  });

  it('홈은 최근 대화 20개만 요청하고(limit=20) 그 이상은 보여주지 않는다', async () => {
    const sessions = Array.from({ length: 25 }, (_, index) =>
      makeSession({ title: `대화 ${String(index)}`, lastActiveAt: new Date(Date.UTC(2026, 2, 1, 0, index)).toISOString() }),
    );
    const api = stubAppApi([], { sessions });
    await renderAppAt('/');

    const list = await within(homeSection()).findByRole('list', { name: '최근 대화' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(20);
    // 가장 최근 것이 먼저 (서버 정렬 규칙)
    expect(within(list).getAllByRole('link')[0]?.textContent).toBe('대화 24');
    expect(within(list).queryByRole('link', { name: '대화 4' })).toBeNull();
    expect(api.calls()).toContain(HOME_SESSIONS_CALL);
  });

  it('목록 안의 모든 링크는 접근 가능한 이름이 있다', async () => {
    stubAppApi([], { sessions: [makeSession({ title: '' }), makeSession({ title: '이름 있는 대화' })] });
    await renderAppAt('/');
    await within(homeSection()).findByRole('list', { name: '최근 대화' });

    for (const link of within(homeSection()).getAllByRole('link')) {
      expect((link.getAttribute('aria-label') ?? link.textContent).trim(), link.outerHTML).not.toBe('');
    }
  });
});

describe('캐릭터 상세 "이 캐릭터와의 대화"', () => {
  async function openDetail(count = 1) {
    const character = makeCharacter({ name: '상세 캐릭터' });
    const other = makeCharacter({ name: '다른 캐릭터' });
    const own = Array.from({ length: count }, (_, index) =>
      makeSession({
        title: `상세 대화 ${String(index)}`,
        character: { id: character.id, name: character.name },
        lastActiveAt: new Date(Date.UTC(2026, 2, 1, 0, index)).toISOString(),
      }),
    );
    const foreign = makeSession({ title: '남의 대화', character: { id: other.id, name: other.name } });
    const api = stubAppApi([character, other], { sessions: [...own, foreign] });
    await renderAppAt(`/characters/${character.id}`);
    await screen.findByRole('heading', { level: 2, name: '상세 캐릭터' });
    return { api, character };
  }

  it('그 캐릭터의 대화만 ?characterId= 로 요청해 보여주고, 항목에 캐릭터 이름은 반복하지 않는다 (limit 없음)', async () => {
    const { api, character } = await openDetail(2);

    const list = await screen.findByRole('list', { name: '이 캐릭터와의 대화' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getAllByRole('link').map((link) => link.textContent)).toEqual(['상세 대화 1', '상세 대화 0']);
    expect(within(list).queryByRole('link', { name: '남의 대화' })).toBeNull();
    expect(within(list).queryByText('상세 캐릭터')).toBeNull();
    expect(api.calls()).toContain(`GET /api/sessions?characterId=${character.id}`);
    expect(api.calls().some((call) => call.includes('limit='))).toBe(false);
    expect(screen.getByRole('heading', { level: 3, name: '이 캐릭터와의 대화' })).toBeTruthy();
  });

  it('대화가 없으면 같은 빈 상태 문구를 보여준다', async () => {
    const character = makeCharacter({ name: '빈 상세' });
    stubAppApi([character]);
    await renderAppAt(`/characters/${character.id}`);

    const section = await screen.findByRole('region', { name: '이 캐릭터와의 대화' });
    expect(await within(section).findByText('아직 대화가 없습니다.')).toBeTruthy();
  });

  it('목록 조회가 실패해도 상세 화면은 그대로이고 목록 영역에만 오류와 "다시 시도"가 보인다', async () => {
    const user = userEvent.setup();
    const characterId = CharacterIdSchema.parse(globalThis.crypto.randomUUID());
    const character = makeCharacter({ id: characterId, name: '목록 실패 예시' });
    let failing = true;
    stubAppApi([character], {
      sessions: [makeSession({ title: '복구된 대화', character: { id: characterId, name: character.name } })],
      interceptApi: (request) =>
        failing && request.path.startsWith('/api/sessions') ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined,
    });
    await renderAppAt(`/characters/${characterId}`);

    const section = await screen.findByRole('region', { name: '이 캐릭터와의 대화' });
    const alert = await within(section).findByRole('alert');
    expect(within(alert).getByText('대화 목록을 불러오지 못했습니다.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '목록 실패 예시' })).toBeTruthy();

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

    expect(await within(section).findByRole('link', { name: '복구된 대화' })).toBeTruthy();
  });

  it('미리보기는 첫 인사 메시지의 원문을 치환해 보여준다', async () => {
    const character = makeCharacter({ name: '미리보기 캐릭터' });
    const session = makeSession({ title: '미리보기 대화', character: { id: character.id, name: character.name } });
    stubAppApi([character], {
      sessions: [session],
      messages: { [session.id]: [makeSessionMessage({ content: '안녕하세요, {{user}}. 저는 {{char}}입니다.' })] },
    });
    await renderAppAt(`/characters/${character.id}`);

    expect(await screen.findByText('안녕하세요, 사용자. 저는 미리보기 캐릭터입니다.')).toBeTruthy();
  });
});
