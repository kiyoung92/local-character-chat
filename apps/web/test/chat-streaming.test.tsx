import { ModelProfileIdSchema } from '@lcc/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import type { OpenChatOptions } from './chat-support';
import {
  GENERATION_NOT_FOUND_STEP,
  announcementRegion,
  composer,
  describedText,
  isSendBlocked,
  messageItemById,
  messageItems,
  openChat,
  scrollToMock,
  sendButton,
  setScrollMetrics,
} from './chat-support';
import { makeSessionMessage } from './support';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// 스트리밍 화면 (AC24~AC28, AC30, AC32): 진행 표시, 막힌 이유, D13 안내, 완료/실패 처리, 새로고침 뒤 붙기, 자동 스크롤

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

const WAIT_REASON = '응답이 끝날 때까지 기다려 주세요.';
const NOTICE = '오래된 대화 일부가 문맥에서 제외되었습니다';
const PLACEHOLDER = '응답을 생성하는 중…';
const COMPLETE = '응답이 완료되었습니다';
const FAILED = '응답을 만들지 못했습니다';
const STREAM_LOST = '응답 상태를 확인하지 못했습니다. 페이지를 새로 고쳐 주세요.';

// 이 탭에서 한 번 보내고 스트림이 열린 상태까지 진행한다
async function sendOne(text = '진행 예시') {
  const chat = await openChat();
  await chat.user.type(composer(), `${text}{Enter}`);
  const stream = await chat.backend.nextStream(0);
  return { ...chat, stream, assistantId: stream.generationId };
}

// 새로고침 직후처럼 서버 목록의 리프가 streaming인 대화를 연다
async function openStreamingLeaf(prepare?: OpenChatOptions['prepare'], content = '') {
  const question = makeSessionMessage({ role: 'user', content: '이어 보는 질문' });
  const leaf = makeSessionMessage({
    role: 'assistant',
    status: 'streaming',
    content,
    parentId: question.id,
    modelProfileId: ModelProfileIdSchema.parse('qwen3-8b'),
  });
  const chat = await openChat({ messages: [question, leaf], ...(prepare === undefined ? {} : { prepare }) });
  return { ...chat, question, leaf };
}

function listCalls(chat: { readonly api: { calls: () => readonly string[] }; readonly session: { readonly id: string } }): number {
  return chat.api.calls().filter((call) => call === `GET /api/sessions/${chat.session.id}/messages`).length;
}

describe('전송 직후와 토큰 진행 (AC24)', () => {
  it('202를 받으면 입력창을 비우고 사용자 말풍선과 aria-busy인 assistant 말풍선("응답을 생성하는 중…")을 보인다', async () => {
    const { assistantId } = await sendOne('사용자가 보낸 말');

    expect(composer().value).toBe('');
    const items = messageItems();
    expect(items).toHaveLength(2);
    expect(within(items[0] ?? document.body).getByText('사용자가 보낸 말')).toBeTruthy();
    const assistant = messageItemById(assistantId);
    expect(assistant?.getAttribute('aria-busy')).toBe('true');
    expect(assistant?.dataset['status']).toBe('streaming');
    expect(within(assistant ?? document.body).getByText(PLACEHOLDER)).toBeTruthy();
  });

  it('토큰이 올 때마다 본문이 늘어난다: 중간 상태가 2개 이상 보인다', async () => {
    const { stream, assistantId } = await sendOne();
    stream.meta();

    stream.token('안');
    expect(await screen.findByText('안')).toBeTruthy();
    stream.token('녕');
    expect(await screen.findByText('안녕')).toBeTruthy();
    stream.token('하세요');
    expect(await screen.findByText('안녕하세요')).toBeTruthy();

    const assistant = messageItemById(assistantId);
    expect(assistant?.getAttribute('aria-busy')).toBe('true');
    expect(within(assistant ?? document.body).queryByText(PLACEHOLDER)).toBeNull();
  });

  it('프레임이 임의 지점에서 쪼개져 와도 토큰을 한 번만 반영한다', async () => {
    const { stream } = await sendOne();
    stream.meta();
    const frame = `id: 0\nevent: token\ndata: ${JSON.stringify({ text: '쪼갠 토큰' })}\n\n`;
    const cut = frame.indexOf('data:') + 3;

    stream.push(frame.slice(0, cut));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('쪼갠 토큰')).toBeNull();
    stream.push(frame.slice(cut));

    expect(await screen.findByText('쪼갠 토큰')).toBeTruthy();
  });

  it('토큰은 평문으로 그린다 (HTML을 해석하지 않고 줄바꿈을 유지한다)', async () => {
    const { stream, assistantId } = await sendOne();
    stream.meta();

    stream.token('<b>굵게</b>\n둘째 줄');

    await waitFor(() => {
      expect(messageItemById(assistantId)?.textContent).toContain('<b>굵게</b>\n둘째 줄');
    });
    expect(messageItemById(assistantId)?.querySelector('b')).toBeNull();
  });

  it('토큰마다 알림 영역을 갱신하지 않는다 (진행 중 polite 영역은 비어 있다)', async () => {
    const { stream } = await sendOne();
    stream.meta();
    stream.token('가');
    await screen.findByText('가');
    stream.token('나');
    await screen.findByText('가나');

    expect(announcementRegion().textContent).toBe('');
  });
});

describe('응답 생성 중 입력창과 보내기 (AC25)', () => {
  it('보내기는 aria-disabled이고 이유("응답이 끝날 때까지 기다려 주세요.")가 aria-describedby로 연결된다. 입력창은 편집할 수 있다', async () => {
    const { user, backend, stream } = await sendOne();
    stream.meta();
    stream.token('쓰는 중');
    await screen.findByText('쓰는 중');

    await user.type(composer(), '다음 질문 미리 쓰기');

    expect(composer().value).toBe('다음 질문 미리 쓰기');
    expect(composer().hasAttribute('disabled')).toBe(false);
    expect(composer().hasAttribute('readonly')).toBe(false);
    expect(isSendBlocked()).toBe(true);
    expect(describedText(sendButton())).toEqual([WAIT_REASON]);

    await user.click(sendButton());
    await user.keyboard('{Enter}');
    expect(backend.posts).toHaveLength(1);
    expect(composer().value).toBe('다음 질문 미리 쓰기');
  });

  it('응답이 끝나면 쓰던 입력으로 바로 보낼 수 있다', async () => {
    const { user, backend, stream, settle, assistantId } = await sendOne();
    stream.meta();
    await user.type(composer(), '미리 쓴 질문');
    expect(isSendBlocked()).toBe(true);

    settle(assistantId, { status: 'complete', content: '끝난 응답', finishReason: 'stop' });
    stream.done();

    await waitFor(() => {
      expect(isSendBlocked()).toBe(false);
    });
    expect(sendButton().getAttribute('aria-describedby')).toBeNull();
    await user.click(sendButton());
    await waitFor(() => {
      expect(backend.posts).toHaveLength(2);
    });
    expect(backend.posts[1]?.request.body).toEqual({ content: '미리 쓴 질문' });
  });
});

describe('D13 제외 안내 (AC26, DQ5)', () => {
  it('이 탭에서 보낸 응답의 meta에서 excludedCount > 0이면 그 응답 말풍선 안에 role=status로 정확한 문구를 보인다', async () => {
    const { stream, assistantId } = await sendOne();

    stream.meta({ excludedCount: 2 });

    const notice = await screen.findByText(NOTICE);
    expect(notice.getAttribute('role')).toBe('status');
    expect(messageItemById(assistantId)?.contains(notice)).toBe(true);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
  });

  it('excludedCount가 0이면 보이지 않는다', async () => {
    const { stream } = await sendOne();

    stream.meta({ excludedCount: 0 });
    stream.token('본문');

    await screen.findByText('본문');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('응답이 끝난 뒤에도 다음 전송 전까지 유지되고, 다음 전송에서 사라진다 (새 meta가 오기 전에도)', async () => {
    const { user, backend, stream, settle, assistantId } = await sendOne();
    stream.meta({ excludedCount: 3 });
    await screen.findByText(NOTICE);
    settle(assistantId, { status: 'complete', content: '첫 응답', finishReason: 'stop' });
    stream.done();
    await screen.findByText('첫 응답');
    expect(screen.queryByText(NOTICE)).toBeTruthy();

    await user.type(composer(), '두 번째 질문{Enter}');
    await backend.nextStream(1);

    await waitFor(() => {
      expect(screen.queryByText(NOTICE)).toBeNull();
    });
  });

  it('다음 응답의 meta가 excludedCount 0이면 새 응답에도 보이지 않는다', async () => {
    const { user, backend, stream, settle, assistantId } = await sendOne();
    stream.meta({ excludedCount: 3 });
    await screen.findByText(NOTICE);
    settle(assistantId, { status: 'complete', content: '첫 응답', finishReason: 'stop' });
    stream.done();
    await screen.findByText('첫 응답');
    await user.type(composer(), '두 번째 질문{Enter}');
    const second = await backend.nextStream(1);

    second.meta({ excludedCount: 0 });
    second.token('둘째 응답');

    await screen.findByText('둘째 응답');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('새로고침(다른 곳에서 시작된 응답에 붙기) 뒤에는 excludedCount > 0이어도 보이지 않는다', async () => {
    const { leaf, backend } = await openStreamingLeaf();
    const stream = await backend.nextStream(0);

    stream.meta({ excludedCount: 5, assistantMessageId: leaf.id });
    stream.token('이어 받는 본문');

    await screen.findByText('이어 받는 본문');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

describe('응답 완료 (AC27)', () => {
  it('done: polite 영역에 한 번 알리고, 목록을 다시 읽어 서버 확정본을 보이며, 포커스는 입력창에 남고, 길이 안내는 없다', async () => {
    const chat = await sendOne();
    const { stream, settle, assistantId, api } = chat;
    stream.meta();
    stream.token('스트림으로 받은');
    await screen.findByText('스트림으로 받은');
    const before = listCalls(chat);
    settle(assistantId, { status: 'complete', content: '서버에 저장된 최종 응답', finishReason: 'stop' });

    stream.done('stop');

    await waitFor(() => {
      expect(announcementRegion().textContent).toBe(COMPLETE);
    });
    expect(screen.getAllByText(COMPLETE)).toHaveLength(1);
    expect(await screen.findByText('서버에 저장된 최종 응답')).toBeTruthy();
    expect(screen.queryByText('스트림으로 받은')).toBeNull();
    expect(listCalls(chat)).toBeGreaterThan(before);
    expect(api.calls().some((call) => call.startsWith('GET /api/sessions') && !call.includes('/messages'))).toBe(true);
    expect(messageItemById(assistantId)?.dataset['status']).toBe('complete');
    expect(messageItemById(assistantId)?.getAttribute('aria-busy')).toBeNull();
    expect(screen.queryByText('최대 길이에 도달해 응답이 끝났습니다.')).toBeNull();
    expect(document.activeElement).toBe(composer());
  });

  it('보내기 버튼으로 보냈어도 응답이 끝난 뒤 포커스는 입력창에 있다', async () => {
    const { user, backend, settle } = await openChat();
    await user.type(composer(), '버튼으로 전송');
    await user.click(sendButton());
    const stream = await backend.nextStream(0);
    stream.meta();
    settle(stream.generationId, { status: 'complete', content: '응답', finishReason: 'stop' });

    stream.done();

    await screen.findByText('응답');
    expect(document.activeElement).toBe(composer());
  });

  it('finishReason이 length이면 "최대 길이에 도달해 응답이 끝났습니다." 안내를 보인다', async () => {
    const { stream, settle, assistantId } = await sendOne();
    stream.meta();
    settle(assistantId, { status: 'complete', content: '길어서 끊긴 응답', finishReason: 'length' });

    stream.done('length');

    expect(await screen.findByText('최대 길이에 도달해 응답이 끝났습니다.')).toBeTruthy();
    expect(await screen.findByText('길어서 끊긴 응답')).toBeTruthy();
  });

  it('다음 전송을 시작하면 이전 알림은 비워진다', async () => {
    const { user, backend, stream, settle, assistantId } = await sendOne();
    stream.meta();
    settle(assistantId, { status: 'complete', content: '응답', finishReason: 'stop' });
    stream.done();
    await waitFor(() => {
      expect(announcementRegion().textContent).toBe(COMPLETE);
    });

    await user.type(composer(), '다음 질문{Enter}');
    await backend.nextStream(1);

    await waitFor(() => {
      expect(announcementRegion().textContent).toBe('');
    });
  });
});

describe('응답 실패와 종료 이벤트 (AC28, AC35)', () => {
  it('error: 실패 말풍선(라벨, 코드별 한국어 안내, 부분 응답)을 보이고 사용자 말풍선은 남으며 보내기가 다시 켜진다', async () => {
    const { user, stream, settle, assistantId } = await sendOne('실패할 질문');
    stream.meta();
    stream.token('부분 응답');
    await screen.findByText('부분 응답');
    settle(assistantId, { status: 'failed', content: '부분 응답', errorCode: 'ollama_unavailable' });

    stream.error('ollama_unavailable');

    const bubble = await waitFor(() => {
      const item = messageItemById(assistantId);
      if (item?.dataset['status'] !== 'failed') {
        throw new Error('not failed yet');
      }
      return item;
    });
    expect(within(bubble).getByText('응답 실패')).toBeTruthy();
    expect(within(bubble).getByText('Ollama에 연결할 수 없어 응답을 만들지 못했습니다. Ollama가 실행 중인지 확인하세요.')).toBeTruthy();
    expect(within(bubble).getByText('부분 응답')).toBeTruthy();
    expect(screen.getByText('실패할 질문')).toBeTruthy();
    expect(announcementRegion().textContent).toBe(FAILED);

    await user.type(composer(), '다시 시도');
    expect(isSendBlocked()).toBe(false);
  });

  it('model_not_installed 실패 안내에는 이 대화의 모델 이름이 들어간다', async () => {
    const { stream, settle, assistantId } = await sendOne();
    stream.meta();
    settle(assistantId, { status: 'failed', content: '', errorCode: 'model_not_installed' });

    stream.error('model_not_installed');

    expect(await screen.findByText('모델 qwen3:8b이(가) 설치되어 있지 않습니다. `ollama pull qwen3:8b`로 설치하거나 다른 모델을 선택하세요.')).toBeTruthy();
  });

  it('error 이벤트가 meta보다 먼저(토큰 없이) 와도 실패 말풍선을 그리고 보내기가 다시 켜진다', async () => {
    const { user, stream, settle, assistantId } = await sendOne();
    settle(assistantId, { status: 'failed', content: '', errorCode: 'timeout' });

    stream.meta();
    stream.error('timeout');

    expect(await screen.findByText('응답 시간이 초과되었습니다.')).toBeTruthy();
    await user.type(composer(), '다시');
    expect(isSendBlocked()).toBe(false);
  });

  it('cancelled: 내용이 없으면 "응답이 중단되었습니다"를 보이고 실패와 같은 알림을 한 번 낸다', async () => {
    const { stream, settle, assistantId } = await sendOne();
    stream.meta();
    settle(assistantId, { status: 'cancelled', content: '' });

    stream.cancelled();

    expect(await screen.findByText('응답이 중단되었습니다')).toBeTruthy();
    expect(messageItemById(assistantId)?.dataset['status']).toBe('cancelled');
    expect(announcementRegion().textContent).toBe(FAILED);
  });

  it('cancelled: 부분 내용이 있으면 "중단됨"과 함께 보인다', async () => {
    const { stream, settle, assistantId } = await sendOne();
    stream.meta();
    stream.token('중간까지');
    settle(assistantId, { status: 'cancelled', content: '중간까지' });

    stream.cancelled();

    expect(await screen.findByText('중단됨')).toBeTruthy();
    expect(screen.getByText('중간까지')).toBeTruthy();
  });

  it('blocked: 중립 안내만 보이고 보내기가 다시 켜진다', async () => {
    const { user, stream, settle, assistantId } = await sendOne();
    stream.meta();
    settle(assistantId, { status: 'blocked', content: '' });

    stream.blocked();

    expect(await screen.findByText('표시할 수 없는 응답입니다.')).toBeTruthy();
    await user.type(composer(), '다음');
    expect(isSendBlocked()).toBe(false);
  });
});

describe('새로고침 뒤 진행 중인 응답에 붙기 (AC30)', () => {
  it('목록의 리프가 streaming이면 POST 없이 스트림에 붙고, 그동안 보내기를 막고, 끝나면 다시 켠다', async () => {
    const { user, backend, leaf, settle } = await openStreamingLeaf();
    const stream = await backend.nextStream(0);

    expect(stream.generationId).toBe(leaf.id);
    expect(backend.posts).toHaveLength(0);
    expect(messageItemById(leaf.id)?.getAttribute('aria-busy')).toBe('true');
    expect(isSendBlocked()).toBe(true);
    expect(describedText(sendButton())).toEqual([WAIT_REASON]);
    await user.type(composer(), '끝나면 보낼 말');
    expect(describedText(sendButton())).toEqual([WAIT_REASON]);

    stream.meta({ assistantMessageId: leaf.id });
    stream.token('처음부터 ');
    stream.token('다시 받는 본문');
    expect(await screen.findByText('처음부터 다시 받는 본문')).toBeTruthy();
    settle(leaf.id, { status: 'complete', content: '처음부터 다시 받는 본문', finishReason: 'stop' });
    stream.done();

    await waitFor(() => {
      expect(isSendBlocked()).toBe(false);
    });
    expect(messageItemById(leaf.id)?.dataset['status']).toBe('complete');
    expect(screen.getAllByText('처음부터 다시 받는 본문')).toHaveLength(1);
  });

  it('meta마다 본문을 비운다: 연결이 끊겼다 다시 붙으면 처음부터 다시 받아도 중복되지 않는다', async () => {
    const { backend, leaf } = await openStreamingLeaf();
    const first = await backend.nextStream(0);
    first.meta({ assistantMessageId: leaf.id });
    first.token('A');
    first.token('B');
    expect(await screen.findByText('AB')).toBeTruthy();

    first.close();
    const second = await backend.nextStream(1);
    second.meta({ assistantMessageId: leaf.id });

    expect(await screen.findByText(PLACEHOLDER)).toBeTruthy();
    expect(screen.queryByText('AB')).toBeNull();
    second.token('A');
    second.token('B');
    second.token('C');
    expect(await screen.findByText('ABC')).toBeTruthy();
    expect(screen.queryByText('ABAB')).toBeNull();
    expect(screen.queryByText('ABABC')).toBeNull();
  });

  it('이 탭에서 보낸 응답에 다시 붙어도 D13 안내는 그대로 유지된다', async () => {
    const { stream, assistantId, backend } = await sendOne();
    stream.meta({ excludedCount: 2 });
    stream.token('가');
    await screen.findByText('가');
    await screen.findByText(NOTICE);

    stream.close();
    const second = await backend.nextStream(1);
    second.meta({ assistantMessageId: assistantId, excludedCount: 2 });
    second.token('가나');

    expect(await screen.findByText('가나')).toBeTruthy();
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
  });

  it('스트림이 404(GENERATION_NOT_FOUND)이면 목록을 다시 읽고, 서버에서 이미 끝난 응답이면 확정본을 보이며 더 붙지 않는다', async () => {
    const question = makeSessionMessage({ role: 'user', content: '질문' });
    const leaf = makeSessionMessage({ role: 'assistant', status: 'streaming', content: '', parentId: question.id });
    const chat = await openChat({
      messages: [question, leaf],
      prepare: (backend, session) => {
        // 붙으려는 순간 서버는 이미 응답을 끝내고 버퍼에서 지운 상태다
        backend.queueStream(() => {
          backend.settle(session.id, leaf.id, { status: 'complete', content: '이미 끝난 응답', finishReason: 'stop' });
          return GENERATION_NOT_FOUND_STEP();
        });
      },
    });

    expect(await screen.findByText('이미 끝난 응답')).toBeTruthy();
    expect(messageItemById(leaf.id)?.dataset['status']).toBe('complete');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(chat.backend.streamRequests).toHaveLength(1);
    expect(screen.queryByText(STREAM_LOST)).toBeNull();
    expect(chat.backend.posts).toHaveLength(0);
  });

  it('네트워크 오류로 한 번 실패한 뒤 다시 붙으면 정상적으로 이어 받는다 (안내 없음)', async () => {
    const { backend, leaf } = await openStreamingLeaf((target) => {
      target.queueStream(() => {
        throw new TypeError('Failed to fetch');
      });
    });

    const stream = await backend.nextStream(0);
    stream.meta({ assistantMessageId: leaf.id });
    stream.token('복구된 본문');

    expect(await screen.findByText('복구된 본문')).toBeTruthy();
    expect(backend.streamRequests).toHaveLength(2);
    expect(screen.queryByText(STREAM_LOST)).toBeNull();
  });

  it('연결이 끊겨 두 번 실패하면 더 붙지 않고 "응답 상태를 확인하지 못했습니다. 페이지를 새로 고쳐 주세요."를 보인다 (최대 2회)', async () => {
    const { backend, leaf } = await openStreamingLeaf((target) => {
      target.queueStream(GENERATION_NOT_FOUND_STEP, GENERATION_NOT_FOUND_STEP);
    });

    const alert = await screen.findByText(STREAM_LOST);
    expect(alert.getAttribute('role')).toBe('alert');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(backend.streamRequests).toHaveLength(2);
    expect(messageItemById(leaf.id)?.dataset['status']).toBe('streaming');
  });

  it('종료 이벤트 없이 끝나는 연결도 실패로 세어 두 번째에서 멈춘다', async () => {
    const { backend } = await openStreamingLeaf();
    const first = await backend.nextStream(0);
    first.close();
    const second = await backend.nextStream(1);

    second.close();

    expect(await screen.findByText(STREAM_LOST)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(backend.streamRequests).toHaveLength(2);
  });

  it('붙은 응답이 끝나면 포기 안내가 생기지 않는다 (정상 흐름)', async () => {
    const { backend, leaf, settle } = await openStreamingLeaf();
    const stream = await backend.nextStream(0);
    stream.meta({ assistantMessageId: leaf.id });
    settle(leaf.id, { status: 'complete', content: '완료', finishReason: 'stop' });
    stream.done();

    await screen.findByText('완료');
    expect(screen.queryByText(STREAM_LOST)).toBeNull();
    expect(backend.streamRequests).toHaveLength(1);
  });

  it('화면을 떠나면(언마운트) 스트림 읽기를 취소하고 서버에는 아무것도 보내지 않는다', async () => {
    const { backend, api, unmount } = await openStreamingLeaf();
    const stream = await backend.nextStream(0);
    expect(stream.signal?.aborted).toBe(false);

    unmount();

    expect(stream.signal?.aborted).toBe(true);
    expect(api.mutations()).toHaveLength(0);
  });
});

describe('자동 스크롤 (AC32)', () => {
  it('맨 아래에 있으면 토큰이 늘 때 맨 아래로 따라간다', async () => {
    const { stream } = await sendOne();
    stream.meta();
    setScrollMetrics({ innerHeight: 800, scrollY: 1200, scrollHeight: 2000 });
    fireEvent.scroll(window);
    scrollToMock().mockClear();

    stream.token('따라가는 중');
    await screen.findByText('따라가는 중');

    expect(scrollToMock()).toHaveBeenCalledWith(0, 2000);
  });

  it('위로 올려 읽는 중이면 따라가지 않는다', async () => {
    const { stream } = await sendOne();
    stream.meta();
    setScrollMetrics({ innerHeight: 800, scrollY: 100, scrollHeight: 2000 });
    fireEvent.scroll(window);
    scrollToMock().mockClear();

    stream.token('읽는 중');
    await screen.findByText('읽는 중');
    stream.token('계속');
    await screen.findByText('읽는 중계속');

    expect(scrollToMock()).not.toHaveBeenCalled();
  });

  it('맨 아래에서 48px 이내면 맨 아래로 보고, 49px 이상 떨어지면 따라가지 않는다 (경계)', async () => {
    const { stream } = await sendOne();
    stream.meta();
    // innerHeight + scrollY = scrollHeight - 48
    setScrollMetrics({ innerHeight: 800, scrollY: 1152, scrollHeight: 2000 });
    fireEvent.scroll(window);
    scrollToMock().mockClear();
    stream.token('가');
    await screen.findByText('가');
    expect(scrollToMock()).toHaveBeenCalledWith(0, 2000);

    setScrollMetrics({ innerHeight: 800, scrollY: 1151, scrollHeight: 2000 });
    fireEvent.scroll(window);
    scrollToMock().mockClear();
    stream.token('나');
    await screen.findByText('가나');
    expect(scrollToMock()).not.toHaveBeenCalled();
  });

  it('위로 올렸다가 다시 맨 아래로 내려오면 다시 따라간다', async () => {
    const { stream } = await sendOne();
    stream.meta();
    setScrollMetrics({ innerHeight: 800, scrollY: 0, scrollHeight: 2000 });
    fireEvent.scroll(window);
    stream.token('가');
    await screen.findByText('가');
    scrollToMock().mockClear();

    setScrollMetrics({ innerHeight: 800, scrollY: 1200, scrollHeight: 2000 });
    fireEvent.scroll(window);
    stream.token('나');
    await screen.findByText('가나');

    expect(scrollToMock()).toHaveBeenCalledWith(0, 2000);
  });
});
