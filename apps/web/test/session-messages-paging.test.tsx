import type { SessionMessage } from '@lcc/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { composer, isSendBlocked, messageItems, openChat, scrollToMock, setScrollMetrics } from './chat-support';
import { apiErrorResponse, deferred, makeSessionMessage } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 메시지 페이지네이션 (AC31, DQ3-A): 최신 페이지, "이전 메시지 더 보기", 스크롤 기준점, 실패 안내

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

const LOAD_OLDER = '이전 메시지 더 보기';
const LOAD_OLDER_FAILED = '이전 메시지를 불러오지 못했습니다.';

// 120개의 메시지 (오래된 것부터). 내용은 "메시지 N" (1부터)
function longConversation(count = 120): readonly SessionMessage[] {
  const messages: SessionMessage[] = [];
  for (let index = 0; index < count; index += 1) {
    messages.push(
      makeSessionMessage({
        content: `메시지 ${String(index + 1)}`,
        role: index % 2 === 0 ? 'assistant' : 'user',
        parentId: messages.at(-1)?.id ?? null,
      }),
    );
  }
  return messages;
}

function contents(): readonly string[] {
  return messageItems().map((item) => within(item).getByText(/^메시지 \d+$/).textContent);
}

function loadOlderButton(): HTMLElement {
  return screen.getByRole('button', { name: LOAD_OLDER });
}

function messageRequests(api: { calls: () => readonly string[] }, sessionId: string): readonly string[] {
  return api.calls().filter((call) => call.startsWith(`GET /api/sessions/${sessionId}/messages`));
}

describe('최신 페이지와 이전 메시지 더 보기 (AC31)', () => {
  it('처음에는 최신 50개만 오래된 순서로 보이고 쿼리 없는 요청 한 번이며 "이전 메시지 더 보기" 버튼이 있다', async () => {
    const all = longConversation();
    const { api, session } = await openChat({ messages: all });

    expect(contents()).toHaveLength(50);
    expect(contents()[0]).toBe('메시지 71');
    expect(contents()[49]).toBe('메시지 120');
    expect(loadOlderButton()).toBeTruthy();
    expect(messageRequests(api, session.id)).toEqual([`GET /api/sessions/${session.id}/messages`]);
  });

  it('버튼을 누르면 가장 오래된 표시 메시지 ID를 before로 보내 더 오래된 페이지를 위에 붙인다 (순서 유지)', async () => {
    const all = longConversation();
    const { user, api, session } = await openChat({ messages: all });
    const oldestShown = all[70];

    await user.click(loadOlderButton());

    await waitFor(() => {
      expect(contents()).toHaveLength(100);
    });
    expect(messageRequests(api, session.id)).toEqual([
      `GET /api/sessions/${session.id}/messages`,
      `GET /api/sessions/${session.id}/messages?before=${oldestShown?.id ?? ''}`,
    ]);
    expect(contents()[0]).toBe('메시지 21');
    expect(contents()[99]).toBe('메시지 120');
    expect(contents()).toEqual(Array.from({ length: 100 }, (_unused, index) => `메시지 ${String(index + 21)}`));
    expect(screen.queryAllByText('메시지 71')).toHaveLength(1);
  });

  it('끝까지 읽어 nextBefore가 null이면 버튼이 사라진다', async () => {
    const { user } = await openChat({ messages: longConversation() });

    await user.click(loadOlderButton());
    await waitFor(() => {
      expect(contents()).toHaveLength(100);
    });
    await user.click(loadOlderButton());

    await waitFor(() => {
      expect(contents()).toHaveLength(120);
    });
    expect(screen.queryByRole('button', { name: LOAD_OLDER })).toBeNull();
    expect(contents()[0]).toBe('메시지 1');
  });

  it('메시지가 한 페이지 이하이면 버튼이 없다 (nextBefore가 null)', async () => {
    await openChat({ messages: longConversation(50) });

    expect(contents()).toHaveLength(50);
    expect(screen.queryByRole('button', { name: LOAD_OLDER })).toBeNull();
  });

  it('메시지가 없으면 목록도 버튼도 없다', async () => {
    await openChat({ messages: [] });

    expect(screen.queryByRole('list', { name: '메시지 목록' })).toBeNull();
    expect(screen.queryByRole('button', { name: LOAD_OLDER })).toBeNull();
    expect(screen.getByText('아직 메시지가 없습니다.')).toBeTruthy();
  });

  it('불러오는 중에는 aria-disabled/aria-busy이고 다시 눌러도 요청은 한 번이다', async () => {
    const pending = deferred<Response>();
    const all = longConversation();
    const { user, api, session } = await openChat({
      messages: all,
      interceptApi: (request) => (request.path.includes('?before=') ? pending.promise : undefined),
    });

    await user.click(loadOlderButton());
    await waitFor(() => {
      expect(loadOlderButton().getAttribute('aria-busy')).toBe('true');
    });
    await user.click(loadOlderButton());
    await user.click(loadOlderButton());

    expect(loadOlderButton().getAttribute('aria-disabled')).toBe('true');
    expect(messageRequests(api, session.id).filter((call) => call.includes('?before='))).toHaveLength(1);
    pending.reject(new TypeError('cancelled by test'));
  });

  it('이전 페이지를 읽은 뒤 새 메시지를 보내 목록을 다시 읽어도 읽어 둔 페이지 수가 유지되고 중복이 없다', async () => {
    const { user, api, backend, session } = await openChat({ messages: longConversation() });
    await user.click(loadOlderButton());
    await waitFor(() => {
      expect(contents()).toHaveLength(100);
    });

    await user.type(composer(), '새 질문{Enter}');
    const stream = await backend.nextStream(0);
    stream.meta();

    // 서버의 최신 50개 창이 두 칸 밀리고, 이전 페이지(50개)도 그만큼 다시 읽는다: 메시지 23~120 + 새 말풍선 2개
    await waitFor(() => {
      expect(within(messageItems()[0] ?? document.body).queryByText('메시지 23')).toBeTruthy();
    });
    const ids = messageItems().map((item) => item.dataset['messageId']);
    expect(ids).toHaveLength(100);
    expect(new Set(ids).size).toBe(100);
    expect(within(messageItems().at(-2) ?? document.body).getByText('새 질문')).toBeTruthy();
    expect(messageItems().at(-1)?.dataset['status']).toBe('streaming');
    expect(messageRequests(api, session.id).filter((call) => call.includes('?before='))).toHaveLength(2);
  });

  it('보낸 직후 목록 끝에 사용자 말풍선과 생성 중인 assistant 말풍선이 붙고 보내기는 막힌다', async () => {
    const { user, backend } = await openChat({ messages: longConversation() });

    await user.type(composer(), '질문{Enter}');
    await backend.nextStream(0);

    await waitFor(() => {
      expect(messageItems().at(-1)?.dataset['status']).toBe('streaming');
    });
    expect(within(messageItems().at(-2) ?? document.body).getByText('질문')).toBeTruthy();
    expect(messageItems()).toHaveLength(50);
    expect(isSendBlocked()).toBe(true);
  });
});

describe('스크롤 기준점 (AC31)', () => {
  it('이전 페이지를 위에 붙인 뒤 보던 위치(문서 끝에서의 거리)를 유지하도록 스크롤한다', async () => {
    const { user } = await openChat({ messages: longConversation() });
    // 문서 높이는 목록 항목 수에 비례한다 (항목 하나 100px)
    setScrollMetrics({ innerHeight: 800, scrollY: 300, scrollHeight: () => messageItems().length * 100 });
    scrollToMock().mockClear();

    await user.click(loadOlderButton());
    await waitFor(() => {
      expect(contents()).toHaveLength(100);
    });

    // 불러오기 전: 높이 5000, scrollY 300 → 끝에서 4700. 불러온 뒤: 높이 10000 → scrollY 5300
    expect(scrollToMock()).toHaveBeenCalledWith(0, 5300);
    expect(scrollToMock()).not.toHaveBeenCalledWith(0, 10_000);
  });

  it('이전 페이지를 불러오는 동안은 맨 아래로 끌려가지 않는다 (맨 아래에 있었더라도)', async () => {
    const { user } = await openChat({ messages: longConversation() });
    setScrollMetrics({ innerHeight: 800, scrollY: 4200, scrollHeight: () => messageItems().length * 100 });
    scrollToMock().mockClear();

    await user.click(loadOlderButton());
    await waitFor(() => {
      expect(contents()).toHaveLength(100);
    });

    // 맨 아래(10000)가 아니라 기준점(끝에서 800)을 복원한다
    expect(scrollToMock()).toHaveBeenCalledWith(0, 9200);
    expect(scrollToMock()).not.toHaveBeenCalledWith(0, 10_000);
  });
});

describe('이전 메시지 불러오기 실패', () => {
  it('실패하면 role=alert로 알리고 버튼과 이미 보이던 메시지는 그대로이며, 스크롤을 옮기지 않는다', async () => {
    let failing = true;
    const { user } = await openChat({
      messages: longConversation(),
      interceptApi: (request) => (failing && request.path.includes('?before=') ? apiErrorResponse(500, 'INTERNAL', 'failed') : undefined),
    });
    setScrollMetrics({ innerHeight: 800, scrollY: 300, scrollHeight: () => messageItems().length * 100 });
    scrollToMock().mockClear();

    await user.click(loadOlderButton());

    const alert = await screen.findByText(LOAD_OLDER_FAILED);
    expect(alert.getAttribute('role')).toBe('alert');
    expect(contents()).toHaveLength(50);
    expect(loadOlderButton().getAttribute('aria-disabled')).toBeNull();
    expect(scrollToMock()).not.toHaveBeenCalled();

    failing = false;
    await user.click(loadOlderButton());
    await waitFor(() => {
      expect(contents()).toHaveLength(100);
    });
    expect(screen.queryByText(LOAD_OLDER_FAILED)).toBeNull();
    expect(scrollToMock()).toHaveBeenCalledWith(0, 5300);
  });

  it('실패해도 입력창과 보내기는 그대로 동작한다', async () => {
    const { user, backend } = await openChat({
      messages: longConversation(),
      interceptApi: (request) => (request.path.includes('?before=') ? apiErrorResponse(500, 'INTERNAL', 'failed') : undefined),
    });
    await user.click(loadOlderButton());
    await screen.findByText(LOAD_OLDER_FAILED);

    await user.type(composer(), '그래도 보내기{Enter}');

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
  });
});
