import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { apiErrorResponse, asButton, deferred, makeCharacter, renderAppAt, stubAppApi } from './support';
import type { AppApiOptions } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 캐릭터 상세와 삭제 (AC23, AC24, AC26): 요약 표시, 삭제 확인 대화상자, 삭제 뒤 홈 이동과 안내

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

// 서버가 상세 조회를 실패시키는 횟수: 처음 1회 + 재시도 3회
const FAILED_LOAD_ATTEMPTS = 4;

const dateTimeFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

async function openDetail(overrides: Parameters<typeof makeCharacter>[0] = {}, options: AppApiOptions = {}) {
  const character = makeCharacter({ name: '상세 예시', ...overrides });
  const api = stubAppApi([character], options);
  const rendered = await renderAppAt(`/characters/${character.id}`);
  await screen.findByRole('heading', { level: 2, name: character.name });
  return { api, character, ...rendered };
}

function deleteButton(): HTMLButtonElement {
  return asButton(screen.getByRole('button', { name: '캐릭터 삭제' }));
}

function definitionOf(term: string): HTMLElement {
  const dt = screen.getByText(term, { selector: 'dt' });
  const dd = dt.nextElementSibling;
  if (!(dd instanceof HTMLElement)) {
    throw new Error(`${term} has no definition`);
  }
  return dd;
}

describe('상세 화면 (결정 Q4a: 요약)', () => {
  it('이름(h2), "버전 N · 저장 일시", 언어, 설명, 첫 인사, 목록 개수, 대화 수를 보여주고 GET 상세 하나와 대화 목록(GET /api/sessions?characterId=) 하나만 요청한다', async () => {
    const createdAt = '2026-02-03T04:05:06.000Z';
    const { api, character } = await openDetail({
      sessionCount: 3,
      currentVersion: {
        versionNo: 7,
        createdAt,
        lang: 'en',
        description: '캐릭터 설명\n둘째 줄',
        greeting: '안녕하세요',
        alternateGreetings: ['대체 하나', '대체 둘'],
        exampleDialogs: ['예시 하나'],
      },
    });

    expect(screen.getByRole('heading', { level: 2, name: '상세 예시' })).toBeTruthy();
    const meta = screen.getByText(/^버전 7 ·/);
    expect(meta.textContent).toBe(`버전 7 · ${dateTimeFormat.format(new Date(createdAt))}`);
    expect(within(meta).getByText(dateTimeFormat.format(new Date(createdAt))).getAttribute('datetime')).toBe(createdAt);
    expect(definitionOf('언어').textContent).toBe('English');
    expect(definitionOf('설명').textContent).toBe('캐릭터 설명\n둘째 줄');
    expect(definitionOf('첫 인사').textContent).toBe('안녕하세요');
    expect(definitionOf('목록').textContent).toBe('대체 인사 2개 · 예시 대화 1개');
    expect(definitionOf('대화').textContent).toBe('대화 3개');
    expect(api.calls()).toEqual([`GET /api/characters/${character.id}`, `GET /api/sessions?characterId=${character.id}`]);
  });

  it('언어 라벨은 한국어/English/日本語이다', async () => {
    for (const [lang, label] of [
      ['ko', '한국어'],
      ['ja', '日本語'],
    ] as const) {
      const { unmount } = await openDetail({ currentVersion: { lang } });
      expect(definitionOf('언어').textContent).toBe(label);
      unmount();
    }
  });

  it('설명/첫 인사가 비어 있으면 자리표시자를 보여주고, 목록과 대화는 0개이다', async () => {
    await openDetail();

    expect(within(definitionOf('설명')).getByText('설명이 없습니다.')).toBeTruthy();
    expect(within(definitionOf('첫 인사')).getByText('첫 인사가 없습니다.')).toBeTruthy();
    expect(definitionOf('목록').textContent).toBe('대체 인사 0개 · 예시 대화 0개');
    expect(definitionOf('대화').textContent).toBe('대화 0개');
  });

  it('첫 인사 미리보기는 앞 200자(코드 포인트 기준)만 보여주고 "…"을 붙인다 (설명은 전체)', async () => {
    const description = '설'.repeat(500);
    await openDetail({ currentVersion: { description, greeting: `${'가'.repeat(199)}😀나다라` } });

    expect(definitionOf('첫 인사').textContent).toBe(`${'가'.repeat(199)}😀…`);
    expect(definitionOf('설명').textContent).toBe(description);
  });

  it('200자 이하의 첫 인사는 그대로 보여준다', async () => {
    const greeting = '가'.repeat(200);
    await openDetail({ currentVersion: { greeting } });

    expect(definitionOf('첫 인사').textContent).toBe(greeting);
  });

  it('모든 내용은 HTML이 아니라 텍스트로만 그린다', async () => {
    const { container } = await openDetail({
      name: '<i>기울임</i> 이름',
      currentVersion: { description: '<img src="x" onerror="alert(1)">', greeting: '<script>alert(1)</script>' },
    });

    expect(screen.getByRole('heading', { level: 2, name: '<i>기울임</i> 이름' })).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('i')).toBeNull();
    expect(definitionOf('설명').textContent).toBe('<img src="x" onerror="alert(1)">');
  });

  it('긴 이름은 어디서든 줄바꿈하고, 제목 계층은 h1 -> h2 -> h3("이 캐릭터와의 대화")이다 (AC25, AC26)', async () => {
    await openDetail({ name: '가'.repeat(80) });

    expect(screen.getByRole('heading', { level: 2 }).className).toContain('[overflow-wrap:anywhere]');
    expect(screen.getAllByRole('heading').map((heading) => heading.tagName)).toEqual(['H1', 'H2', 'H3']);
    expect(screen.getByRole('region', { name: '가'.repeat(80) })).toBeTruthy();
  });

  it('"캐릭터 편집" 링크는 편집 화면으로 간다. "새 대화" 버튼이 주 동작이고, 대화상자가 열리기 전에는 "대화 시작" 버튼이 없다 (I4)', async () => {
    const user = userEvent.setup();
    const { character, router } = await openDetail();
    expect(screen.getByRole('button', { name: '새 대화' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '대화 시작' })).toBeNull();
    expect(screen.queryByRole('link', { name: /대화 시작|채팅 시작/ })).toBeNull();
    expect(screen.getByRole('link', { name: '캐릭터 편집' }).getAttribute('href')).toBe(`/characters/${character.id}/edit`);

    await user.click(screen.getByRole('link', { name: '캐릭터 편집' }));

    expect(await screen.findByRole('heading', { level: 2, name: '‘상세 예시’ 편집' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/characters/${character.id}/edit`);
  });
});

describe('상세 화면: 로딩, 404, 오류 (AC24)', () => {
  it('불러오는 동안 "불러오는 중…"만 보여준다', async () => {
    const pending = deferred<Response>();
    const character = makeCharacter({ name: '느린 예시' });
    stubAppApi([character], { intercept: () => pending.promise });
    await renderAppAt(`/characters/${character.id}`);

    expect(screen.getByText('불러오는 중…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '캐릭터 삭제' })).toBeNull();
    expect(screen.queryByRole('link', { name: '캐릭터 편집' })).toBeNull();
  });

  it('API가 404이면 전역 404가 아니라 "캐릭터를 찾을 수 없습니다"와 "홈으로 이동"을 보여주고 헤더를 유지한다', async () => {
    const user = userEvent.setup();
    const api = stubAppApi();
    await renderAppAt('/characters/123e4567-e89b-42d3-a456-426614174000');

    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터를 찾을 수 없습니다' })).toBeTruthy();
    expect(screen.getByText('삭제되었거나 존재하지 않는 캐릭터입니다.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: '로컬 캐릭터 채팅' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: '주요 메뉴' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '캐릭터 삭제' })).toBeNull();
    expect(api.calls()).toHaveLength(1);

    const home = within(screen.getByRole('main')).getByRole('link', { name: '홈으로 이동' });
    expect(home.getAttribute('href')).toBe('/');
    await user.click(home);
    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
  });

  it('조회가 실패하면 role=alert 오류와 "다시 시도"를 보여주고, 누르면 다시 불러온다', async () => {
    const user = userEvent.setup();
    let failing = true;
    const character = makeCharacter({ name: '재시도 예시' });
    const api = stubAppApi([character], {
      intercept: () => (failing ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined),
    });
    await renderAppAt(`/characters/${character.id}`);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('캐릭터를 불러오지 못했습니다.')).toBeTruthy();
    expect(api.calls()).toHaveLength(FAILED_LOAD_ATTEMPTS);

    failing = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('heading', { level: 2, name: '재시도 예시' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('삭제 확인 대화상자 (AC23)', () => {
  it('대화가 없으면 이름, "이 캐릭터와의 대화는 없습니다.", "되돌릴 수 없습니다."를 보여주고 "취소"에 포커스한다', async () => {
    const user = userEvent.setup();
    const { api } = await openDetail({ name: '삭제 예시', sessionCount: 0 });

    await user.click(deleteButton());

    const dialog = screen.getByRole('dialog', { name: '캐릭터 삭제' });
    expect(within(dialog).getByRole('heading', { level: 2, name: '캐릭터 삭제' })).toBeTruthy();
    expect(within(dialog).getByText('‘삭제 예시’ 캐릭터를 삭제할까요?')).toBeTruthy();
    expect(within(dialog).getByText('이 캐릭터와의 대화는 없습니다.')).toBeTruthy();
    expect(within(dialog).getByText('되돌릴 수 없습니다.')).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '취소' }));
    expect(dialog.getAttribute('aria-describedby')).not.toBeNull();
    expect(api.mutations()).toEqual([]);
  });

  it('대화가 N개면 "이 캐릭터와의 대화 N개도 함께 숨겨집니다."를 보여준다', async () => {
    const user = userEvent.setup();
    await openDetail({ name: '대화 많은 예시', sessionCount: 12 });

    await user.click(deleteButton());

    const dialog = screen.getByRole('dialog', { name: '캐릭터 삭제' });
    expect(within(dialog).getByText('이 캐릭터와의 대화 12개도 함께 숨겨집니다.')).toBeTruthy();
    expect(within(dialog).queryByText('이 캐릭터와의 대화는 없습니다.')).toBeNull();
  });

  it('"취소"로 닫으면 요청 없이 닫히고 포커스가 "캐릭터 삭제" 버튼으로 돌아간다', async () => {
    const user = userEvent.setup();
    const { api } = await openDetail();
    await user.click(deleteButton());

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(deleteButton());
    });
    expect(api.mutations()).toEqual([]);
    expect(screen.getByRole('heading', { level: 2, name: '상세 예시' })).toBeTruthy();
  });

  it('Esc(cancel 이벤트)로 닫으면 요청 없이 닫히고 포커스가 돌아간다', async () => {
    const user = userEvent.setup();
    const { api } = await openDetail();
    await user.click(deleteButton());

    expect(fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))).toBe(false);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(deleteButton());
    expect(api.mutations()).toEqual([]);
  });

  it('"삭제"를 누르면 DELETE 한 번 후 홈으로 이동해 "‘이름’ 캐릭터를 삭제했습니다."를 알리고 "캐릭터" 제목에 포커스한다. 목록에서 사라진다', async () => {
    const user = userEvent.setup();
    const keep = makeCharacter({ name: '남는 예시', updatedAt: '2026-01-01T00:00:00.000Z' });
    const target = makeCharacter({ name: '삭제 대상', updatedAt: '2026-02-01T00:00:00.000Z' });
    const api = stubAppApi([keep, target]);
    const { router } = await renderAppAt(`/characters/${target.id}`);
    await screen.findByRole('heading', { level: 2, name: '삭제 대상' });
    await user.click(deleteButton());

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    const heading = await screen.findByRole('heading', { level: 2, name: '캐릭터' });
    expect(router.state.location.pathname).toBe('/');
    expect(await screen.findByText('‘삭제 대상’ 캐릭터를 삭제했습니다.')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expect(api.mutations().map((request) => `${request.method} ${request.path}`)).toEqual([`DELETE /api/characters/${target.id}`]);
    expect(screen.queryByRole('dialog')).toBeNull();
    const list = await screen.findByRole('list', { name: '캐릭터' });
    expect(within(list).queryByRole('link', { name: '삭제 대상' })).toBeNull();
    expect(within(list).getByRole('link', { name: '남는 예시' })).toBeTruthy();
    // 삭제된 캐릭터의 상세를 다시 요청하지 않는다 (404를 만들지 않는다)
    const calls = api.calls();
    const afterDelete = calls.slice(calls.indexOf(`DELETE /api/characters/${target.id}`) + 1);
    expect(afterDelete).not.toContain(`GET /api/characters/${target.id}`);
  });

  it('삭제 요청 중에는 두 버튼이 aria-disabled(disabled 아님)이고 반복 클릭과 Esc를 무시하며 포커스가 눌렀던 버튼에 남고, 완료되면 이동한다', async () => {
    const user = userEvent.setup();
    const pending = deferred<Response>();
    const { api } = await openDetail({}, { intercept: (request) => (request.method === 'DELETE' ? pending.promise : undefined) });
    await user.click(deleteButton());
    const dialog = screen.getByRole('dialog');
    const confirm = asButton(within(dialog).getByRole('button', { name: '삭제' }));
    const cancel = asButton(within(dialog).getByRole('button', { name: '취소' }));

    await user.click(confirm);

    await waitFor(() => {
      expect(confirm.getAttribute('aria-disabled')).toBe('true');
    });
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    expect(confirm.disabled).toBe(false);
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    expect(cancel.hasAttribute('aria-busy')).toBe(false);
    expect(cancel.disabled).toBe(false);
    // 요청 중에도 눌렀던 버튼이 포커스를 유지한다
    expect(document.activeElement).toBe(confirm);

    // 반복 클릭(확인/취소)과 Esc는 아무 일도 하지 않는다
    await user.click(cancel);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(document.activeElement).toBe(cancel);
    await user.click(confirm);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(document.activeElement).toBe(confirm);
    expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(api.mutations()).toHaveLength(1);

    await act(async () => {
      pending.resolve(new Response(null, { status: 204 }));
      await pending.promise;
    });
    expect(await screen.findByText('‘상세 예시’ 캐릭터를 삭제했습니다.')).toBeTruthy();
    expect(api.mutations()).toHaveLength(1);
  });

  it('삭제가 실패하면 대화상자 안에 오류를 보이고 닫히지 않으며, 다시 눌러 성공할 수 있다', async () => {
    const user = userEvent.setup();
    let failing = true;
    const { api } = await openDetail(
      {},
      { intercept: (request) => (request.method === 'DELETE' && failing ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) },
    );
    await user.click(deleteButton());

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    const alert = await within(screen.getByRole('dialog')).findByRole('alert');
    expect(alert.textContent).toBe('삭제하지 못했습니다. 잠시 후 다시 시도하세요.');
    const retry = asButton(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
    // 오류가 보인 뒤에도 눌렀던 버튼이 포커스를 유지하고, 요청이 끝났으므로 aria-disabled/aria-busy는 사라진다
    expect(document.activeElement).toBe(retry);
    expect(retry.hasAttribute('aria-disabled')).toBe(false);
    expect(retry.getAttribute('aria-busy')).toBe('false');
    expect(retry.disabled).toBe(false);
    expect(screen.getByRole('heading', { level: 2, name: '상세 예시' })).toBeTruthy();

    failing = false;
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('‘상세 예시’ 캐릭터를 삭제했습니다.')).toBeTruthy();
    expect(api.mutations()).toHaveLength(2);
  });

  it('실패 뒤 대화상자를 닫았다가 다시 열면 이전 오류가 남아 있지 않다', async () => {
    const user = userEvent.setup();
    await openDetail({}, { intercept: (request) => (request.method === 'DELETE' ? apiErrorResponse(500, 'INTERNAL', 'Internal server error') : undefined) });
    await user.click(deleteButton());
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
    await within(screen.getByRole('dialog')).findByRole('alert');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));

    await user.click(deleteButton());

    expect(within(screen.getByRole('dialog')).queryByRole('alert')).toBeNull();
  });

  it('다른 곳에서 이미 삭제되어 404이면 홈으로 이동해 "이미 삭제된 캐릭터입니다."를 알린다', async () => {
    const user = userEvent.setup();
    const { api, character } = await openDetail();
    api.deleteElsewhere(character.id);
    await user.click(deleteButton());

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('이미 삭제된 캐릭터입니다.')).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: '캐릭터' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('캐릭터를 찾을 수 없습니다')).toBeNull();
  });
});

describe('저장 직후 안내 (flash)', () => {
  it('이전 화면이 넘긴 "저장했습니다"를 polite 상태 영역에 보여주고 제목에 포커스하며, 삭제 대화상자를 열면 안내를 지운다', async () => {
    const user = userEvent.setup();
    const { character, router } = await openDetail();
    expect(screen.queryByText('저장했습니다')).toBeNull();

    await act(async () => {
      await router.navigate({ to: '/characters/$id', params: { id: character.id }, state: { flash: '저장했습니다' } });
    });

    const status = await screen.findByText('저장했습니다');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: '상세 예시' }));
    });

    await user.click(deleteButton());

    expect(screen.queryByText('저장했습니다')).toBeNull();
  });

  it('안내를 받은 항목을 떠났다가 뒤로 돌아오면 안내와 제목 포커스가 반복되지 않는다', async () => {
    const { character, router } = await openDetail();
    await act(async () => {
      await router.navigate({ to: '/characters/$id', params: { id: character.id }, state: { flash: '저장했습니다' } });
    });
    await screen.findByText('저장했습니다');
    const heading = screen.getByRole('heading', { level: 2, name: '상세 예시' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    // 받은 문구는 히스토리 상태에서 지워진다
    await waitFor(() => {
      expect(router.state.location.state.flash).toBeUndefined();
    });

    await act(async () => {
      await router.navigate({ to: '/characters/$id/edit', params: { id: character.id } });
    });
    await screen.findByRole('heading', { level: 2, name: '‘상세 예시’ 편집' });
    await act(async () => {
      router.history.back();
      await router.load();
    });

    const restored = await screen.findByRole('heading', { level: 2, name: '상세 예시' });
    expect(router.state.location.pathname).toBe(`/characters/${character.id}`);
    expect(screen.queryByText('저장했습니다')).toBeNull();
    // 포커스 이동 effect가 다시 돌 시간을 준 뒤에도 제목으로 옮겨지지 않는다
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('저장했습니다')).toBeNull();
    expect(document.activeElement).not.toBe(restored);
  });

  it('삭제 뒤 홈으로 이동할 때의 안내는 히스토리 상태를 지우는 동작과 무관하게 계속 보인다', async () => {
    const user = userEvent.setup();
    const { router } = await openDetail();
    await user.click(deleteButton());

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('‘상세 예시’ 캐릭터를 삭제했습니다.')).toBeTruthy();
    const heading = await screen.findByRole('heading', { level: 2, name: '캐릭터' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    await waitFor(() => {
      expect(router.state.location.state.flash).toBeUndefined();
    });
    // 상태가 지워진 뒤에도 화면의 안내는 남아 있다
    expect(screen.getByText('‘상세 예시’ 캐릭터를 삭제했습니다.')).toBeTruthy();
  });
});
