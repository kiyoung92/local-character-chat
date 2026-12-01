import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { sessionMessagesQueryKey, sessionQueryKey } from '../src/api/sessions';
import type { SessionMessagePages } from '../src/api/sessions';

import {
  GENERATION_NOT_FOUND_STEP,
  announcementRegion,
  composer,
  isLatestPageRequest,
  isSendBlocked,
  latestPageResponse,
  messageItemById,
  messageItems,
  openChat,
  scrollToMock,
  sendButton,
  setScrollMetrics,
  describedText,
} from './chat-support';
import { apiErrorResponse, deferred, makeSessionMessage } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';
import type { OpenChatOptions } from './chat-support';
import type { SessionMessage } from '@lcc/shared';

// I6b 1차 리뷰 수정(CR-1~CR-6) 회귀 테스트 (CR-7)

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

const LOAD_OLDER = '이전 메시지 더 보기';
const LOAD_OLDER_FAILED = '이전 메시지를 불러오지 못했습니다.';
const START_TEXT = '대화의 처음입니다';
const IN_PROGRESS = '다른 창에서 응답을 만들고 있습니다. 완료된 뒤 다시 보내 주세요.';
const STREAM_LOST = '응답 상태를 확인하지 못했습니다. 페이지를 새로 고쳐 주세요.';
const COMPLETE = '응답이 완료되었습니다';
const WAIT_REASON = '응답이 끝날 때까지 기다려 주세요.';
const NOTICE = '오래된 대화 일부가 문맥에서 제외되었습니다';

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

function loadOlderButton(): HTMLElement {
  return screen.getByRole('button', { name: LOAD_OLDER });
}

function streamingLeaf(): { readonly messages: readonly SessionMessage[]; readonly leaf: SessionMessage } {
  const question = makeSessionMessage({ role: 'user', content: '이어 보는 질문' });
  const leaf = makeSessionMessage({ role: 'assistant', status: 'streaming', content: '', parentId: question.id });
  return { messages: [question, leaf], leaf };
}

async function openLeaf(options: Omit<OpenChatOptions, 'messages'> = {}) {
  const { messages, leaf } = streamingLeaf();
  const chat = await openChat({ ...options, messages });
  return { ...chat, leaf };
}

// 마운트 시점에 streaming 리프가 이미 캐시에 있어 첫 효과 실행에서 바로 붙는 경우
async function openLeafCached() {
  const { messages, leaf } = streamingLeaf();
  const chat = await openChat({
    messages,
    strictMode: true,
    seed: (queryClient, session) => {
      // 대화 상세도 함께 채워 화면이 곧바로(캐시 데이터로) 그려지게 한다
      queryClient.setQueryData(sessionQueryKey(session.id), session);
      queryClient.setQueryData<SessionMessagePages>(sessionMessagesQueryKey(session.id), {
        pages: [{ items: messages, nextBefore: null }],
        pageParams: [undefined],
      });
    },
  });
  return { ...chat, leaf };
}

async function pause(ms = 50): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('CR-7 StrictMode에서 붙기', () => {
  it('효과가 두 번 실행돼도 살아 있는 스트림은 하나이고 먼저 열린 것은 취소된다', async () => {
    const { backend, leaf } = await openLeafCached();

    await waitFor(() => {
      expect(backend.streams.length).toBeGreaterThanOrEqual(2);
    });
    await pause();

    const alive = backend.streams.filter((stream) => stream.signal?.aborted !== true);
    expect(alive).toHaveLength(1);
    expect(backend.streams[0]?.signal?.aborted).toBe(true);
    expect(backend.streams.at(-1)?.signal?.aborted).toBe(false);

    // 살아 있는 스트림으로 본문이 정상 반영된다
    alive[0]?.meta({ assistantMessageId: leaf.id });
    alive[0]?.token('하나뿐인 스트림');
    expect(await screen.findByText('하나뿐인 스트림')).toBeTruthy();
    expect(screen.getAllByText('하나뿐인 스트림')).toHaveLength(1);
  });

  it('StrictMode에서 보낸 응답도 하나의 스트림으로 이어진다', async () => {
    const { user, backend } = await openChat({ strictMode: true });
    await user.type(composer(), '질문{Enter}');
    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    await pause();

    const alive = backend.streams.filter((stream) => stream.signal?.aborted !== true);
    expect(alive).toHaveLength(1);
    alive[0]?.meta();
    alive[0]?.token('본문');
    expect(await screen.findByText('본문')).toBeTruthy();
  });
});

describe('CR-1 다시 읽기와 이전 메시지 불러오기가 겹칠 때', () => {
  async function openWithHeldRefetch() {
    const heldRefetch = deferred<Response>();
    let holding = false;
    let sessionIdRef = '';
    const chat = await openChat({
      messages: longConversation(),
      interceptApi: (request) => {
        if (holding && isLatestPageRequest(request, sessionIdRef)) {
          holding = false;
          return heldRefetch.promise;
        }
        return undefined;
      },
    });
    sessionIdRef = chat.session.id;
    return {
      ...chat,
      hold: () => {
        holding = true;
      },
      release: () => {
        heldRefetch.resolve(latestPageResponse(chat.api, chat.session.id));
      },
    };
  }

  it('목록을 다시 읽는 중에는 버튼이 aria-disabled이고 눌러도 요청하지 않으며, 끝나면 다시 불러올 수 있다', async () => {
    const { user, api, queryClient, session, hold, release } = await openWithHeldRefetch();
    hold();

    void queryClient.invalidateQueries({ queryKey: sessionMessagesQueryKey(session.id) });
    await waitFor(() => {
      expect(loadOlderButton().getAttribute('aria-disabled')).toBe('true');
    });
    expect(loadOlderButton().getAttribute('aria-busy')).toBe('false');
    await user.click(loadOlderButton());
    fireEvent.click(loadOlderButton());

    expect(api.calls().filter((call) => call.includes('?before='))).toHaveLength(0);
    expect(messageItems()).toHaveLength(50);

    release();
    await waitFor(() => {
      expect(loadOlderButton().getAttribute('aria-disabled')).toBeNull();
    });
    await user.click(loadOlderButton());
    await waitFor(() => {
      expect(messageItems()).toHaveLength(100);
    });
    expect(api.calls().filter((call) => call.includes('?before='))).toHaveLength(1);
  });

  it('무시된 클릭은 기준점을 남기지 않아 맨 아래에서는 계속 따라간다', async () => {
    const { user, backend, queryClient, session, hold, release } = await openWithHeldRefetch();
    hold();
    void queryClient.invalidateQueries({ queryKey: sessionMessagesQueryKey(session.id) });
    await waitFor(() => {
      expect(loadOlderButton().getAttribute('aria-disabled')).toBe('true');
    });
    await user.click(loadOlderButton());
    release();
    await waitFor(() => {
      expect(loadOlderButton().getAttribute('aria-disabled')).toBeNull();
    });
    setScrollMetrics({ innerHeight: 800, scrollY: 1200, scrollHeight: 2000 });
    fireEvent.scroll(window);

    await user.type(composer(), '질문{Enter}');
    const stream = await backend.nextStream(0);
    stream.meta();
    scrollToMock().mockClear();
    stream.token('따라간다');
    await screen.findByText('따라간다');

    expect(scrollToMock()).toHaveBeenCalledWith(0, 2000);
  });

  it('불러오는 도중 목록 다시 읽기가 끼어들어 취소돼도 기준점이 남지 않아 맨 아래에서 자동 스크롤이 다시 동작한다', async () => {
    const pendingOlder = deferred<Response>();
    const base = longConversation(119);
    // 목록 끝이 생성 중인 응답이다: 토큰이 늘어도 첫 항목은 바뀌지 않으므로 기준점이 남아 있으면 따라가지 못한다
    const leaf = makeSessionMessage({ role: 'assistant', status: 'streaming', content: '', parentId: base.at(-1)?.id ?? null });
    const chat = await openChat({
      messages: [...base, leaf],
      interceptApi: (request) => (request.path.includes('?before=') ? pendingOlder.promise : undefined),
    });
    const { user, backend, queryClient, session } = chat;
    const stream = await backend.nextStream(0);
    stream.meta({ assistantMessageId: leaf.id });
    setScrollMetrics({ innerHeight: 800, scrollY: 300, scrollHeight: () => messageItems().length * 100 });

    await user.click(loadOlderButton());
    await waitFor(() => {
      expect(loadOlderButton().getAttribute('aria-busy')).toBe('true');
    });
    // 응답 종료 등으로 목록을 다시 읽는다 (진행 중이던 이전 페이지 불러오기를 대체한다)
    await queryClient.invalidateQueries({ queryKey: sessionMessagesQueryKey(session.id) });
    await waitFor(() => {
      expect(loadOlderButton().getAttribute('aria-busy')).toBe('false');
    });
    pendingOlder.reject(new TypeError('cancelled by test'));

    // 사용자가 맨 아래로 내려오면 새 토큰을 따라간다
    setScrollMetrics({ innerHeight: 800, scrollY: 4300, scrollHeight: () => messageItems().length * 100 });
    fireEvent.scroll(window);
    scrollToMock().mockClear();
    stream.token('따라간다');
    await screen.findByText('따라간다');

    expect(scrollToMock()).toHaveBeenCalledWith(0, messageItems().length * 100);
    expect(messageItems()).toHaveLength(50);
    expect(loadOlderButton().getAttribute('aria-disabled')).toBeNull();
  });

  it('불러오기가 실패한 뒤에도 기준점이 남지 않아 맨 아래에서는 계속 따라간다', async () => {
    const { user, backend } = await openChat({
      messages: longConversation(),
      interceptApi: (request) => (request.path.includes('?before=') ? apiErrorResponse(500, 'INTERNAL', 'failed') : undefined),
    });
    await user.click(loadOlderButton());
    await screen.findByText(LOAD_OLDER_FAILED);
    setScrollMetrics({ innerHeight: 800, scrollY: 1200, scrollHeight: 2000 });
    fireEvent.scroll(window);

    await user.type(composer(), '질문{Enter}');
    const stream = await backend.nextStream(0);
    stream.meta();
    scrollToMock().mockClear();
    stream.token('따라간다');
    await screen.findByText('따라간다');

    expect(scrollToMock()).toHaveBeenCalledWith(0, 2000);
  });
});

describe('CR-2 알림과 "다른 창에서 응답 중" 안내', () => {
  // 다른 창이 먼저 보낸 것처럼 서버 목록에 생성 중인 리프가 생기고 409가 돌아온다
  function otherTabGeneration(chat: Awaited<ReturnType<typeof openChat>>) {
    chat.backend.queuePost(() => {
      chat.backend.accept(chat.session.id, '다른 창의 메시지');
      return Promise.resolve(apiErrorResponse(409, 'GENERATION_IN_PROGRESS', 'A generation is already in progress'));
    });
  }

  it('스트림이 시작될 때 알림 영역을 비워, 이전 완료 알림 뒤에 붙은 응답의 같은 완료 알림도 다시 알려진다', async () => {
    const chat = await openChat();
    const { user, backend, settle } = chat;
    await user.type(composer(), '첫 질문{Enter}');
    const first = await backend.nextStream(0);
    first.meta();
    settle(first.generationId, { status: 'complete', content: '첫 응답', finishReason: 'stop' });
    first.done();
    await waitFor(() => {
      expect(announcementRegion().textContent).toBe(COMPLETE);
    });

    otherTabGeneration(chat);
    await user.type(composer(), '두 번째 질문{Enter}');
    const second = await backend.nextStream(1);

    // 붙는 순간 비워진다 (같은 문구를 다시 쓰면 DOM이 바뀌지 않아 낭독되지 않는다)
    await waitFor(() => {
      expect(announcementRegion().textContent).toBe('');
    });
    second.meta({ assistantMessageId: second.generationId });
    settle(second.generationId, { status: 'complete', content: '둘째 응답', finishReason: 'stop' });
    second.done();

    await waitFor(() => {
      expect(announcementRegion().textContent).toBe(COMPLETE);
    });
  });

  it('409 안내는 붙은 스트림이 끝나기 전까지 유지되고, 종료 이벤트 직후(목록을 다시 읽기 전에) 안내와 aria-invalid가 사라진다', async () => {
    const heldRefetch = deferred<Response>();
    let holdNext = false;
    let sessionId = '';
    const chat = await openChat({
      interceptApi: (request) => {
        if (holdNext && isLatestPageRequest(request, sessionId)) {
          holdNext = false;
          return heldRefetch.promise;
        }
        return undefined;
      },
    });
    sessionId = chat.session.id;
    const { user, backend, settle, api } = chat;
    otherTabGeneration(chat);
    await user.type(composer(), '내 질문');
    await user.click(sendButton());
    expect((await screen.findByRole('alert')).textContent).toBe(IN_PROGRESS);
    expect(composer().getAttribute('aria-invalid')).toBe('true');
    const stream = await backend.nextStream(0);
    stream.meta({ assistantMessageId: stream.generationId });
    stream.token('다른 창 응답');
    await screen.findByText('다른 창 응답');
    expect(screen.queryByText(IN_PROGRESS)).toBeTruthy();
    expect(composer().getAttribute('aria-invalid')).toBe('true');

    settle(stream.generationId, { status: 'complete', content: '다른 창 응답', finishReason: 'stop' });
    holdNext = true;
    stream.done();

    // 종료 이벤트를 받으면 목록을 다시 읽는 중이어도(아직 도착 전) 안내는 이미 지워진다
    await waitFor(() => {
      expect(announcementRegion().textContent).toBe(COMPLETE);
    });
    expect(screen.queryByText(IN_PROGRESS)).toBeNull();
    expect(composer().getAttribute('aria-invalid')).toBeNull();
    expect(composer().getAttribute('aria-describedby')).toBeNull();
    expect(composer().value).toBe('내 질문');
    heldRefetch.resolve(latestPageResponse(api, sessionId));
    await screen.findByText('다른 창 응답');
  });

  it('붙기를 포기하면(두 번 실패) 안내는 사라지고 STREAM_LOST만 남는다', async () => {
    const chat = await openChat();
    const { user, backend } = chat;
    otherTabGeneration(chat);
    backend.queueStream(GENERATION_NOT_FOUND_STEP, GENERATION_NOT_FOUND_STEP);
    await user.type(composer(), '내 질문');

    await user.click(sendButton());

    expect(await screen.findByText(STREAM_LOST)).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText(IN_PROGRESS)).toBeNull();
    });
    expect(composer().getAttribute('aria-invalid')).toBeNull();
    expect(backend.streamRequests).toHaveLength(2);
  });

  it('다시 읽은 목록에 생성 중인 리프가 없으면 안내를 지우되, 목록이 도착하기 전에는 지우지 않는다', async () => {
    const held = deferred<Response>();
    let holdNext = false;
    let sessionId = '';
    const chat = await openChat({
      interceptApi: (request) => {
        if (holdNext && isLatestPageRequest(request, sessionId)) {
          holdNext = false;
          return held.promise;
        }
        return undefined;
      },
    });
    sessionId = chat.session.id;
    const { user, backend, api } = chat;
    // 서버에서는 생성이 이미 끝났다: 409만 돌아오고 목록에는 생성 중인 리프가 없다
    backend.queuePost(() => {
      holdNext = true;
      return Promise.resolve(apiErrorResponse(409, 'GENERATION_IN_PROGRESS', 'A generation is already in progress'));
    });
    await user.type(composer(), '내 질문');

    await user.click(sendButton());

    expect((await screen.findByRole('alert')).textContent).toBe(IN_PROGRESS);
    await pause();
    // 다시 읽기가 아직 끝나지 않았으므로 안내는 그대로다
    expect(screen.queryByText(IN_PROGRESS)).toBeTruthy();
    expect(composer().getAttribute('aria-invalid')).toBe('true');

    held.resolve(latestPageResponse(api, sessionId));

    await waitFor(() => {
      expect(screen.queryByText(IN_PROGRESS)).toBeNull();
    });
    expect(composer().getAttribute('aria-invalid')).toBeNull();
    expect(backend.streams).toHaveLength(0);
    expect(composer().value).toBe('내 질문');
  });

  it('다른 오류 안내(422 등)는 종료 이벤트로 지워지지 않는다', async () => {
    const chat = await openChat();
    const { user, backend, settle } = chat;
    await user.type(composer(), '첫 질문{Enter}');
    const stream = await backend.nextStream(0);
    stream.meta();
    backend.queuePost(() => Promise.resolve(apiErrorResponse(422, 'CONTEXT_OVERFLOW', '컨텍스트 초과 예시')));
    await user.type(composer(), '둘째');
    // 응답 중이라 보낼 수 없으므로 끝난 뒤 보낸다
    settle(stream.generationId, { status: 'complete', content: '응답', finishReason: 'stop' });
    stream.done();
    await waitFor(() => {
      expect(isSendBlocked()).toBe(false);
    });
    await user.click(sendButton());
    expect((await screen.findByRole('alert')).textContent).toBe('컨텍스트 초과 예시');

    await pause();

    expect(screen.queryByText('컨텍스트 초과 예시')).toBeTruthy();
  });
});

describe('CR-3 포커스와 "대화의 처음입니다"', () => {
  it('모든 메시지 항목은 프로그램으로 포커스할 수 있다 (tabindex=-1)', async () => {
    await openChat({ messages: longConversation(3) });

    const items = messageItems();
    expect(items).toHaveLength(3);
    for (const item of items) {
      expect(item.getAttribute('tabindex')).toBe('-1');
    }
  });

  it('마지막 페이지를 불러와 버튼이 사라지면 가장 오래된 새 항목으로 포커스가 가고 보던 위치는 유지된다', async () => {
    const all = longConversation();
    const { user } = await openChat({ messages: all });
    setScrollMetrics({ innerHeight: 800, scrollY: 300, scrollHeight: () => messageItems().length * 100 });
    await user.click(loadOlderButton());
    await waitFor(() => {
      expect(messageItems()).toHaveLength(100);
    });
    // 아직 더 있으면 포커스는 버튼에 남고 "처음" 안내는 없다
    expect(document.activeElement).toBe(loadOlderButton());
    expect(screen.queryByText(START_TEXT)).toBeNull();
    scrollToMock().mockClear();

    await user.click(loadOlderButton());

    await waitFor(() => {
      expect(messageItems()).toHaveLength(120);
    });
    expect(screen.queryByRole('button', { name: LOAD_OLDER })).toBeNull();
    const oldest = messageItemById(all[0]?.id ?? '');
    expect(oldest).toBeTruthy();
    expect(document.activeElement).toBe(oldest);
    expect(document.activeElement).not.toBe(document.body);
    // 불러오기 전 높이 10000, scrollY 300 → 끝에서 9700. 불러온 뒤 12000 → 2300
    expect(scrollToMock()).toHaveBeenCalledWith(0, 2300);
    expect(screen.getByText(START_TEXT)).toBeTruthy();
  });

  it('"대화의 처음입니다"는 이전 페이지를 불러와 처음까지 간 뒤에만 보인다 (짧은 대화·첫 페이지에서는 없다)', async () => {
    await openChat({ messages: longConversation(3) });
    expect(screen.queryByText(START_TEXT)).toBeNull();
  });

  it('두 페이지짜리 대화는 불러오기 전에는 버튼만, 불러온 뒤에는 안내만 보인다', async () => {
    const { user } = await openChat({ messages: longConversation(80) });
    expect(screen.queryByText(START_TEXT)).toBeNull();
    expect(loadOlderButton()).toBeTruthy();

    await user.click(loadOlderButton());

    await waitFor(() => {
      expect(messageItems()).toHaveLength(80);
    });
    expect(screen.queryByRole('button', { name: LOAD_OLDER })).toBeNull();
    expect(screen.getByText(START_TEXT)).toBeTruthy();
  });

  it('버튼에 포커스가 없었다면 마지막 페이지를 불러와도 포커스를 빼앗지 않는다', async () => {
    await openChat({ messages: longConversation(80) });
    composer().focus();

    fireEvent.click(loadOlderButton());

    await waitFor(() => {
      expect(messageItems()).toHaveLength(80);
    });
    expect(document.activeElement).toBe(composer());
  });
});

describe('CR-4 전송 중 화면을 떠남', () => {
  it('POST가 끝나기 전에 언마운트하면 성공 응답이 와도 스트림을 열지 않는다', async () => {
    const { user, backend, session, router, unmount } = await openChat();
    const pending = deferred<Response>();
    backend.queuePost(() => pending.promise);
    await user.type(composer(), '떠나기 전 질문{Enter}');
    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });

    unmount();
    pending.resolve(backend.accept(session.id, '떠나기 전 질문'));
    await pause();

    expect(backend.streamRequests).toHaveLength(0);
    expect(router.state.location.pathname).toBe(`/sessions/${session.id}`);
  });

  it('POST가 404로 끝나도 언마운트 뒤에는 홈으로 이동하지 않는다', async () => {
    const { user, backend, session, router, unmount } = await openChat();
    const pending = deferred<Response>();
    backend.queuePost(() => pending.promise);
    await user.type(composer(), '떠나기 전 질문{Enter}');
    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });

    unmount();
    pending.resolve(apiErrorResponse(404, 'NOT_FOUND', 'Session not found'));
    await pause();

    expect(router.state.location.pathname).toBe(`/sessions/${session.id}`);
    expect(backend.streamRequests).toHaveLength(0);
  });

  it('POST가 실패해도 언마운트 뒤에는 아무 일도 일어나지 않는다 (네트워크 오류)', async () => {
    const { user, backend, router, session, unmount } = await openChat();
    const pending = deferred<Response>();
    backend.queuePost(() => pending.promise);
    await user.type(composer(), '질문{Enter}');
    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });

    unmount();
    pending.reject(new TypeError('Failed to fetch'));
    await pause();

    expect(router.state.location.pathname).toBe(`/sessions/${session.id}`);
    expect(backend.streamRequests).toHaveLength(0);
  });

  it('언마운트하지 않으면 같은 흐름에서 스트림이 열린다 (대조군)', async () => {
    const { user, backend, session } = await openChat();
    const pending = deferred<Response>();
    backend.queuePost(() => pending.promise);
    await user.type(composer(), '질문{Enter}');
    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });

    pending.resolve(backend.accept(session.id, '질문'));

    await backend.nextStream(0);
  });
});

describe('CR-5 POST 응답보다 먼저 스트림에 붙은 경우', () => {
  it('붙어서 받은 토큰은 유지되고, POST가 끝나면 이 탭의 전송으로 보아 D13 안내가 보이며 사용자 말풍선은 한 번만 보인다', async () => {
    const { user, backend, session, queryClient, settle } = await openChat();
    const pending = deferred<Response>();
    backend.queuePost(() => pending.promise);
    await user.type(composer(), '앞서 붙는 질문{Enter}');
    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    // 서버는 이미 받아들였고, 다시 읽은 목록의 streaming 리프에 먼저 붙는다
    const response = backend.accept(session.id, '앞서 붙는 질문');
    void queryClient.invalidateQueries({ queryKey: sessionMessagesQueryKey(session.id) });
    const stream = await backend.nextStream(0);
    stream.meta({ assistantMessageId: stream.generationId, excludedCount: 2 });
    stream.token('먼저');
    await screen.findByText('먼저');
    // 아직 POST 응답 전: 다른 창에서 붙은 것으로 보므로 안내가 없다
    expect(screen.queryByText(NOTICE)).toBeNull();

    pending.resolve(response);
    await waitFor(() => {
      expect(composer().value).toBe('');
    });
    stream.token(' 이어서');

    expect(await screen.findByText('먼저 이어서')).toBeTruthy();
    expect(await screen.findByText(NOTICE)).toBeTruthy();
    expect(messageItemById(stream.generationId)?.contains(screen.getByText(NOTICE))).toBe(true);
    expect(screen.getAllByText('앞서 붙는 질문')).toHaveLength(1);
    expect(backend.streams).toHaveLength(1);

    settle(stream.generationId, { status: 'complete', content: '먼저 이어서 끝', finishReason: 'stop' });
    stream.done();
    await waitFor(() => {
      expect(announcementRegion().textContent).toBe(COMPLETE);
    });
    expect(await screen.findByText('먼저 이어서 끝')).toBeTruthy();
    expect(messageItemById(stream.generationId)?.dataset['status']).toBe('complete');
    expect(screen.queryByText(NOTICE)).toBeTruthy();
  });

  it('붙은 스트림이 POST 응답 전에 끝나도 종료 상태가 유지되어 다시 열지 않는다', async () => {
    const { user, backend, session, queryClient, settle } = await openChat();
    const pending = deferred<Response>();
    backend.queuePost(() => pending.promise);
    await user.type(composer(), '빠른 질문{Enter}');
    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    const response = backend.accept(session.id, '빠른 질문');
    void queryClient.invalidateQueries({ queryKey: sessionMessagesQueryKey(session.id) });
    const stream = await backend.nextStream(0);
    stream.meta({ assistantMessageId: stream.generationId });
    stream.token('끝난 본문');
    settle(stream.generationId, { status: 'complete', content: '끝난 본문', finishReason: 'stop' });
    stream.done();
    await waitFor(() => {
      expect(announcementRegion().textContent).toBe(COMPLETE);
    });

    pending.resolve(response);
    await waitFor(() => {
      expect(composer().value).toBe('');
    });
    await pause();

    expect(backend.streamRequests).toHaveLength(1);
    expect(messageItemById(stream.generationId)?.dataset['status']).toBe('complete');
    expect(isSendBlocked()).toBe(true);
    await user.type(composer(), '다음');
    expect(isSendBlocked()).toBe(false);
  });
});

describe('CR-6 붙기를 포기한 뒤의 보내기', () => {
  it('meta를 받기 전에 포기해도 보낼 수 있다', async () => {
    const { user } = await openLeaf({
      prepare: (backend) => {
        backend.queueStream(GENERATION_NOT_FOUND_STEP, GENERATION_NOT_FOUND_STEP);
      },
    });
    await screen.findByText(STREAM_LOST);

    await user.type(composer(), '포기 뒤 질문');

    expect(isSendBlocked()).toBe(false);
    expect(sendButton().getAttribute('aria-describedby')).toBeNull();
  });

  it('meta를 받은 뒤 두 번 끊겨 포기해도 보낼 수 있다', async () => {
    const { user, backend, leaf } = await openLeaf();
    const first = await backend.nextStream(0);
    first.meta({ assistantMessageId: leaf.id });
    first.token('조금');
    await screen.findByText('조금');
    first.close();
    const second = await backend.nextStream(1);
    second.meta({ assistantMessageId: leaf.id });
    second.close();

    await screen.findByText(STREAM_LOST);
    await user.type(composer(), '포기 뒤 질문');

    expect(isSendBlocked()).toBe(false);
    expect(describedText(sendButton())).toEqual([]);
  });

  it('포기한 뒤 보냈는데 서버가 아직 생성 중(409)이면 상태를 되돌려 다시 붙고 다시 막는다', async () => {
    const { user, backend, leaf } = await openLeaf();
    const first = await backend.nextStream(0);
    first.close();
    const second = await backend.nextStream(1);
    second.close();
    await screen.findByText(STREAM_LOST);
    backend.queuePost(() => Promise.resolve(apiErrorResponse(409, 'GENERATION_IN_PROGRESS', 'A generation is already in progress')));
    await user.type(composer(), '포기 뒤 질문');
    await user.click(sendButton());

    const third = await backend.nextStream(2);

    expect(third.generationId).toBe(leaf.id);
    await waitFor(() => {
      expect(screen.queryByText(STREAM_LOST)).toBeNull();
    });
    expect(screen.getByText(IN_PROGRESS)).toBeTruthy();
    expect(isSendBlocked()).toBe(true);
    expect(describedText(sendButton())).toContain(WAIT_REASON);
    expect(composer().value).toBe('포기 뒤 질문');
    expect(within(messageItemById(leaf.id) ?? document.body).queryByText('응답을 생성하는 중…')).toBeTruthy();
  });
});
