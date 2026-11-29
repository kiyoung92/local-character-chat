import { CharacterIdSchema, SessionIdSchema } from '@lcc/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { makeCharacter, makeSession, makeSessionMessage, renderAppAt, stubAppApi, stubNoFetch } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 라우팅 계약 (AC1.4): 알 수 없는 경로나 UUID가 아닌 $id는 헤더를 유지한 채 404를 보여주고 API를 호출하지 않는다.
// 유효한 캐릭터 경로는 정확히 필요한 요청만 보낸다 (/characters/new는 요청 없음, 상세는 GET 상세 + 그 캐릭터의 대화 목록, 편집은 GET 상세 하나).
// 유효한 /sessions/$id는 대화 화면이며 GET 대화, GET 메시지, GET 모델을 요청한다.
// 모든 ID는 예제 값이다.

const CHARACTER_ID = '123e4567-e89b-42d3-a456-426614174000';
const SESSION_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const CHARACTER_ID_BRANDED = CharacterIdSchema.parse(CHARACTER_ID);
const SESSION_ID_BRANDED = SessionIdSchema.parse(SESSION_ID);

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

    expect(screen.queryByText(/ 편집$/)).toBeNull();
    expect(screen.queryByRole('textbox', { name: '이름' })).toBeNull();
    expect(screen.queryByText('준비 중')).toBeNull();
    expect(screen.queryByText(/캐릭터 ID/)).toBeNull();
  });

  it('"홈으로 이동" 링크를 누르면 홈 화면으로 이동하고, 그때 캐릭터 목록과 최근 대화(limit 20)만 요청한다', async () => {
    const user = userEvent.setup();
    const api = stubAppApi();
    await renderAppAt('/sessions/123');
    expect(api.calls()).toEqual([]);

    await user.click(screen.getByRole('link', { name: '홈으로 이동' }));

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '최근 대화' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(await screen.findByText('아직 캐릭터가 없습니다')).toBeTruthy();
    expect(await screen.findByText('아직 대화가 없습니다.')).toBeTruthy();
    expect(api.calls()).toEqual(['GET /api/sessions?limit=20', 'GET /api/characters']);
  });
});

describe('유효한 경로', () => {
  it('/characters/new는 $id로 해석되지 않고 만들기 화면(편집기)을 보여주며 요청하지 않는다', async () => {
    const api = stubAppApi();

    await renderAppAt('/characters/new');

    expect(screen.getByRole('heading', { level: 2, name: '캐릭터 만들기' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '이름' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '저장' })).toBeTruthy();
    expect(screen.queryByText('준비 중')).toBeNull();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(screen.queryByRole('heading', { name: '캐릭터를 찾을 수 없습니다' })).toBeNull();
    expect(screen.getByRole('link', { name: '취소' }).getAttribute('href')).toBe('/');
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('/characters/<uuid>는 상세 화면과 편집 링크를 보여주고 GET 상세 하나와 그 캐릭터의 대화 목록 하나만 요청한다', async () => {
    const character = makeCharacter({ id: CHARACTER_ID_BRANDED, name: '상세 예시' });
    const api = stubAppApi([character]);

    await renderAppAt(`/characters/${CHARACTER_ID}`);

    expect(await screen.findByRole('heading', { level: 2, name: '상세 예시' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '캐릭터 편집' }).getAttribute('href')).toBe(`/characters/${CHARACTER_ID}/edit`);
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(api.calls()).toEqual([`GET /api/characters/${CHARACTER_ID}`, `GET /api/sessions?characterId=${CHARACTER_ID}`]);
  });

  it('상세의 "캐릭터 편집" 링크를 누르면 같은 ID의 편집 화면으로 이동하고 조회 외의 요청은 하지 않는다', async () => {
    const user = userEvent.setup();
    const character = makeCharacter({ id: CHARACTER_ID_BRANDED, name: '이동 예시' });
    const api = stubAppApi([character]);
    await renderAppAt(`/characters/${CHARACTER_ID}`);
    await screen.findByRole('heading', { level: 2, name: '이동 예시' });

    await user.click(screen.getByRole('link', { name: '캐릭터 편집' }));

    expect(await screen.findByRole('heading', { level: 2, name: '‘이동 예시’ 편집' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: '이름' })).toHaveProperty('value', '이동 예시');
    expect(api.mutations()).toEqual([]);
    // 편집 화면은 상세를 다시 조회할 뿐 저장 요청은 없다 (대화 목록은 상세 화면에서 한 번만 요청했다)
    expect(api.calls()).toEqual([
      `GET /api/characters/${CHARACTER_ID}`,
      `GET /api/sessions?characterId=${CHARACTER_ID}`,
      `GET /api/characters/${CHARACTER_ID}`,
    ]);
  });

  it('/characters/<uuid>/edit는 편집 화면을 보여주고 GET 상세 하나만 요청한다', async () => {
    const character = makeCharacter({ id: CHARACTER_ID_BRANDED, name: '편집 예시' });
    const api = stubAppApi([character]);

    await renderAppAt(`/characters/${CHARACTER_ID}/edit`);

    expect(await screen.findByRole('heading', { level: 2, name: '‘편집 예시’ 편집' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '캐릭터 편집' })).toBeNull();
    expect(api.calls()).toEqual([`GET /api/characters/${CHARACTER_ID}`]);
  });

  it('API가 404를 주는 유효한 ID는 전역 404가 아니라 "캐릭터를 찾을 수 없습니다"를 보여준다 (상세/편집)', async () => {
    for (const suffix of ['', '/edit']) {
      const api = stubAppApi();

      const { unmount } = await renderAppAt(`/characters/${CHARACTER_ID}${suffix}`);

      expect(await screen.findByRole('heading', { level: 2, name: '캐릭터를 찾을 수 없습니다' })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
      expect(screen.getByRole('heading', { level: 1, name: '로컬 캐릭터 채팅' })).toBeTruthy();
      expect(api.calls()).toEqual([`GET /api/characters/${CHARACTER_ID}`]);
      unmount();
    }
  });

  it('/sessions/<uuid>는 플레이스홀더가 아니라 실제 대화 화면을 보여주고 GET 대화, 메시지, 모델만 요청한다', async () => {
    const session = makeSession({ id: SESSION_ID_BRANDED, title: '라우팅 예시 대화' });
    const api = stubAppApi([], { sessions: [session], messages: { [SESSION_ID]: [makeSessionMessage({ content: '첫 인사 예시' })] } });

    await renderAppAt(`/sessions/${SESSION_ID}`);

    expect(await screen.findByRole('heading', { level: 2, name: '라우팅 예시 대화' })).toBeTruthy();
    expect(await screen.findByText('첫 인사 예시')).toBeTruthy();
    expect(screen.queryByText('준비 중')).toBeNull();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(screen.getByRole('button', { name: '대화 삭제' })).toBeTruthy();
    await screen.findByRole('combobox', { name: '모델' });
    expect([...api.calls()].sort()).toEqual(
      [`GET /api/sessions/${SESSION_ID}`, `GET /api/sessions/${SESSION_ID}/messages`, 'GET /api/models'].sort(),
    );
  });

  it('API가 404를 주는 유효한 대화 ID는 전역 404가 아니라 "대화를 찾을 수 없습니다"를 보여주고 헤더를 유지하며 재시도하지 않는다', async () => {
    const api = stubAppApi();

    await renderAppAt(`/sessions/${SESSION_ID}`);

    expect(await screen.findByRole('heading', { level: 2, name: '대화를 찾을 수 없습니다' })).toBeTruthy();
    expect(screen.getByText('삭제되었거나 존재하지 않는 대화입니다.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: '로컬 캐릭터 채팅' })).toBeTruthy();
    expect(api.calls()).toEqual([`GET /api/sessions/${SESSION_ID}`]);
  });

  it('대문자 UUID도 스키마가 허용하는 한 올바른 경로로 처리된다 (전역 404가 아니라 상세 조회)', async () => {
    const character = makeCharacter({ id: CHARACTER_ID_BRANDED, name: '대문자 예시' });
    const api = stubAppApi([character]);

    await renderAppAt(`/characters/${CHARACTER_ID.toUpperCase()}`);

    expect(await screen.findByRole('heading', { level: 2, name: '대문자 예시' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(api.calls().map((call) => call.toLowerCase())).toEqual([
      `get /api/characters/${CHARACTER_ID}`,
      `get /api/sessions?characterid=${CHARACTER_ID}`,
    ]);
  });

  it('"대화를 찾을 수 없습니다" 화면의 "홈으로 이동" 링크는 홈으로 간다', async () => {
    const user = userEvent.setup();
    stubAppApi();
    await renderAppAt(`/sessions/${SESSION_ID}`);

    await user.click(await within(screen.getByRole('main')).findByRole('link', { name: '홈으로 이동' }));

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '최근 대화' })).toBeTruthy();
  });
});
