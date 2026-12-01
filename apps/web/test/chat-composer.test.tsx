import { IDEMPOTENCY_KEY_PATTERN, ModelProfileIdSchema } from '@lcc/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { COMPOSER_NAME, composer, describedText, isSendBlocked, openChat, sendButton } from './chat-support';
import { FakeMediaQueryList, installMatchMedia, resetThemeEnvironment } from './theme-support';
import { apiErrorResponse, deferred, jsonResponse, makeModels, makeModelsOllamaDown } from './support';

// 입력창과 전송 (AC22, AC23, AC29, AC33, AC34): 보내기 비활성 이유, 중복 전송 방지, Idempotency-Key 재사용 규칙,
// 응답 상태별 안내와 입력 보존, 모델 미설치 차단, 키 규칙

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

const UNINSTALLED_PROFILE = ModelProfileIdSchema.parse('exaone-3.5-7.8b');
const EMPTY_REASON = '메시지를 입력하세요.';
const WAIT_REASON = '응답이 끝날 때까지 기다려 주세요.';
const SEND_FAILED = '메시지를 보내지 못했습니다. 잠시 후 다시 시도하세요.';
const IN_PROGRESS = '다른 창에서 응답을 만들고 있습니다. 완료된 뒤 다시 보내 주세요.';
const CONFLICT_FALLBACK = '대화가 다른 곳에서 바뀌었습니다. 최신 메시지를 확인한 뒤 다시 보내 주세요.';

function installCoarsePointer(): void {
  const matchMedia = vi.fn((query: string): MediaQueryList => new FakeMediaQueryList(query, query === '(pointer: coarse)'));
  for (const target of [window, document.defaultView]) {
    if (target !== null) {
      Object.defineProperty(target, 'matchMedia', { configurable: true, writable: true, value: matchMedia });
    }
  }
}

function keyOf(post: { readonly key: string | undefined } | undefined): string {
  if (post?.key === undefined) {
    throw new Error('missing Idempotency-Key');
  }
  return post.key;
}

describe('입력창과 보내기 버튼 (AC22)', () => {
  it('"메시지" 라벨의 입력창과 "보내기" 버튼이 있고, 빈 입력과 공백뿐인 입력에서는 버튼이 aria-disabled이다 (disabled 속성은 없다)', async () => {
    const { user, backend } = await openChat();

    expect(composer().tagName).toBe('TEXTAREA');
    expect(isSendBlocked()).toBe(true);
    expect(sendButton().hasAttribute('disabled')).toBe(false);
    expect(describedText(sendButton())).toEqual([EMPTY_REASON]);

    await user.type(composer(), '   ');
    expect(isSendBlocked()).toBe(true);
    await user.click(sendButton());
    fireEvent.keyDown(composer(), { key: 'Enter' });
    expect(backend.posts).toHaveLength(0);

    await user.type(composer(), '안녕');
    expect(isSendBlocked()).toBe(false);
    expect(sendButton().getAttribute('aria-describedby')).toBeNull();
  });

  it('입력창은 라벨 "메시지"로 연결되고 목록(ol)의 이름은 "메시지 목록"이라 서로 겹치지 않는다', async () => {
    await openChat({ messages: [] });

    expect(screen.getAllByRole('textbox', { name: COMPOSER_NAME })).toHaveLength(1);
    expect(screen.queryByRole('list', { name: COMPOSER_NAME })).toBeNull();
  });

  it('빈 입력에서 Enter를 눌러도 줄바꿈이 들어가지 않고 보내지도 않는다', async () => {
    const { user, backend } = await openChat();

    await user.type(composer(), '{Enter}');

    expect(composer().value).toBe('');
    expect(backend.posts).toHaveLength(0);
  });
});

describe('한 번만 보낸다 (AC23)', () => {
  it('요청이 진행 중일 때 버튼 연타와 Enter 반복은 POST를 한 번만 보낸다', async () => {
    const { user, backend, session } = await openChat();
    const pending = deferred<Response>();
    backend.queuePost(() => pending.promise);
    await user.type(composer(), '연타 예시');

    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    fireEvent.keyDown(composer(), { key: 'Enter' });
    fireEvent.keyDown(composer(), { key: 'Enter' });

    expect(backend.posts).toHaveLength(1);
    await waitFor(() => {
      expect(sendButton().getAttribute('aria-busy')).toBe('true');
    });
    expect(isSendBlocked()).toBe(true);
    // 진행 중에도 입력창은 그대로다
    expect(composer().value).toBe('연타 예시');

    pending.resolve(backend.accept(session.id, '연타 예시'));
    await waitFor(() => {
      expect(composer().value).toBe('');
    });
    expect(backend.posts).toHaveLength(1);
  });

  it('요청 본문은 {"content": 원문}이고 Idempotency-Key 헤더는 보안 컨텍스트와 무관하게 서버 형식(8~128자)을 만족한다', async () => {
    const { user, backend } = await openChat();
    await user.type(composer(), '  앞뒤 공백 유지  ');

    await user.click(sendButton());

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    const [post] = backend.posts;
    expect(post?.request.method).toBe('POST');
    expect(post?.request.body).toEqual({ content: '  앞뒤 공백 유지  ' });
    expect(keyOf(post)).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(post?.request.headers['content-type']).toBe('application/json');
    expect(post?.request.headers['accept']).toBe('application/json');
  });

  it('네트워크 오류 뒤 같은 내용을 다시 보내면 같은 키를 쓴다 (입력은 남아 있다)', async () => {
    const { user, backend } = await openChat();
    backend.queuePost(() => Promise.reject(new TypeError('Failed to fetch')));
    await user.type(composer(), '재시도 예시');

    await user.click(sendButton());
    expect((await screen.findByRole('alert')).textContent).toBe(SEND_FAILED);
    expect(composer().value).toBe('재시도 예시');

    await user.click(sendButton());
    await waitFor(() => {
      expect(backend.posts).toHaveLength(2);
    });
    expect(keyOf(backend.posts[1])).toBe(keyOf(backend.posts[0]));
  });

  it.each([
    [500, 'INTERNAL'],
    [502, 'BAD_GATEWAY'],
    [503, 'SERVICE_UNAVAILABLE'],
  ])('%i 응답 뒤 같은 내용을 다시 보내면 같은 키를 쓴다 (입력 보존, 일반 실패 안내)', async (status, code) => {
    const { user, backend } = await openChat();
    backend.queuePost(() => Promise.resolve(apiErrorResponse(status, code, 'server error')));
    await user.type(composer(), '서버 오류 예시');

    await user.click(sendButton());
    expect((await screen.findByRole('alert')).textContent).toBe(SEND_FAILED);
    expect(composer().value).toBe('서버 오류 예시');

    await user.click(sendButton());
    await waitFor(() => {
      expect(backend.posts).toHaveLength(2);
    });
    expect(keyOf(backend.posts[1])).toBe(keyOf(backend.posts[0]));
  });

  it('실패 뒤 내용을 바꿔 보내면 새 키를 쓴다', async () => {
    const { user, backend } = await openChat();
    backend.queuePost(() => Promise.reject(new TypeError('Failed to fetch')));
    await user.type(composer(), '처음 내용');
    await user.click(sendButton());
    await screen.findByRole('alert');

    await user.type(composer(), ' 추가');
    await user.click(sendButton());

    await waitFor(() => {
      expect(backend.posts).toHaveLength(2);
    });
    expect(keyOf(backend.posts[1])).not.toBe(keyOf(backend.posts[0]));
    expect(backend.posts[1]?.request.body).toEqual({ content: '처음 내용 추가' });
  });

  it('내용을 바꿨다가 원래대로 돌려 놓으면 (마지막 전송과 같은 내용이면) 키를 다시 쓴다', async () => {
    const { user, backend } = await openChat();
    backend.queuePost(() => Promise.reject(new TypeError('Failed to fetch')));
    await user.type(composer(), '원본');
    await user.click(sendButton());
    await screen.findByRole('alert');
    expect(backend.posts).toHaveLength(1);

    await user.type(composer(), '추가{Backspace}{Backspace}');
    await user.click(sendButton());

    await waitFor(() => {
      expect(backend.posts).toHaveLength(2);
    });
    expect(keyOf(backend.posts[1])).toBe(keyOf(backend.posts[0]));
  });

  it('4xx 응답 뒤에는 같은 내용이라도 새 키를 쓴다', async () => {
    const { user, backend } = await openChat();
    backend.queuePost(() => Promise.resolve(apiErrorResponse(422, 'CONTEXT_OVERFLOW', '컨텍스트 초과')));
    await user.type(composer(), '4xx 예시');
    await user.click(sendButton());
    await screen.findByRole('alert');

    await user.click(sendButton());

    await waitFor(() => {
      expect(backend.posts).toHaveLength(2);
    });
    expect(keyOf(backend.posts[1])).not.toBe(keyOf(backend.posts[0]));
  });

  it('2xx로 받아들여진 뒤에는 같은 내용을 다시 써서 보내도 새 키를 쓴다', async () => {
    const { user, backend, settle } = await openChat();
    await user.type(composer(), '같은 내용');
    await user.click(sendButton());
    const stream = await backend.nextStream(0);
    stream.meta();
    settle(stream.generationId, { status: 'complete', content: '응답', finishReason: 'stop' });
    stream.done();
    await waitFor(() => {
      expect(isSendBlocked()).toBe(true);
    });
    await user.type(composer(), '같은 내용');
    await waitFor(() => {
      expect(isSendBlocked()).toBe(false);
    });

    await user.click(sendButton());

    await waitFor(() => {
      expect(backend.posts).toHaveLength(2);
    });
    expect(keyOf(backend.posts[1])).not.toBe(keyOf(backend.posts[0]));
  });

  it('200(같은 키의 재전송) 응답도 202와 같은 본문으로 처리해 그 생성의 스트림을 연다', async () => {
    const { user, backend } = await openChat();
    const ids = { generationId: crypto.randomUUID(), userMessageId: crypto.randomUUID(), assistantMessageId: crypto.randomUUID() };
    backend.queuePost(() => Promise.resolve(jsonResponse({ ...ids, generationId: ids.assistantMessageId }, 200)));
    await user.type(composer(), '재전송 응답');

    await user.click(sendButton());

    await waitFor(() => {
      expect(composer().value).toBe('');
    });
    const stream = await backend.nextStream(0);
    expect(stream.generationId).toBe(ids.assistantMessageId);
  });
});

describe('전송 응답 처리 (AC29)', () => {
  it('202 응답이면 입력창을 비우고 입력창에 포커스를 둔다 (보내기 버튼으로 보내도)', async () => {
    const { user } = await openChat();
    await user.type(composer(), '버튼으로 전송');

    await user.click(sendButton());

    await waitFor(() => {
      expect(composer().value).toBe('');
    });
    expect(document.activeElement).toBe(composer());
  });

  it('보내는 동안 바뀐 입력은 지우지 않는다', async () => {
    const { user, backend, session } = await openChat();
    const pending = deferred<Response>();
    backend.queuePost(() => pending.promise);
    await user.type(composer(), '보낸 내용');
    await user.click(sendButton());

    await user.type(composer(), ' 그리고 더 쓴 내용');
    pending.resolve(backend.accept(session.id, '보낸 내용'));

    await waitFor(() => {
      expect(backend.streams).toHaveLength(1);
    });
    expect(composer().value).toBe('보낸 내용 그리고 더 쓴 내용');
  });

  it('409 GENERATION_IN_PROGRESS: 안내를 보이고 입력은 남기며 목록을 다시 읽고, 다른 창의 생성에 붙는다', async () => {
    const { user, api, backend, session } = await openChat();
    await user.type(composer(), '다른 창이 생성 중');
    const listCalls = () => api.calls().filter((call) => call === `GET /api/sessions/${session.id}/messages`).length;
    const before = listCalls();
    backend.queuePost(() => {
      // 다른 창이 먼저 보낸 것처럼 서버 목록에 생성 중인 리프가 생긴다
      backend.accept(session.id, '다른 창의 메시지');
      return Promise.resolve(apiErrorResponse(409, 'GENERATION_IN_PROGRESS', 'A generation is already in progress'));
    });

    await user.click(sendButton());

    expect((await screen.findByRole('alert')).textContent).toBe(IN_PROGRESS);
    expect(composer().value).toBe('다른 창이 생성 중');
    expect(sendButton().getAttribute('aria-describedby')).not.toBeNull();
    await waitFor(() => {
      expect(listCalls()).toBeGreaterThan(before);
    });
    // 목록을 다시 읽으면 streaming 리프에 붙는다 (이 탭에서 보낸 것이 아니므로 POST는 한 번뿐이다)
    await backend.nextStream(0);
    expect(backend.posts).toHaveLength(1);
    await waitFor(() => {
      expect(describedText(sendButton())).toContain(WAIT_REASON);
    });
    expect(composer().value).toBe('다른 창이 생성 중');
  });

  it('409 CONFLICT: 서버 메시지를 보이고 입력을 남기며 목록을 다시 읽는다', async () => {
    const { user, api, backend, session } = await openChat();
    backend.queuePost(() => Promise.resolve(apiErrorResponse(409, 'CONFLICT', 'The conversation changed elsewhere')));
    await user.type(composer(), '충돌 예시');
    const listCalls = () => api.calls().filter((call) => call === `GET /api/sessions/${session.id}/messages`).length;
    const before = listCalls();

    await user.click(sendButton());

    expect((await screen.findByRole('alert')).textContent).toBe('The conversation changed elsewhere');
    expect(composer().value).toBe('충돌 예시');
    await waitFor(() => {
      expect(listCalls()).toBeGreaterThan(before);
    });
  });

  it('409인데 본문이 ApiError 형식이 아니면 대체 안내를 보인다', async () => {
    const { user, backend } = await openChat();
    backend.queuePost(() => Promise.resolve(new Response('conflict', { status: 409 })));
    await user.type(composer(), '충돌 예시');

    await user.click(sendButton());

    expect((await screen.findByRole('alert')).textContent).toBe(CONFLICT_FALLBACK);
    expect(composer().value).toBe('충돌 예시');
  });

  it('422(CONTEXT_OVERFLOW 등): 서버 메시지를 보이고 입력을 남긴다', async () => {
    const { user, backend } = await openChat();
    backend.queuePost(() => Promise.resolve(apiErrorResponse(422, 'CONTEXT_OVERFLOW', '고정된 내용만으로 모델 컨텍스트를 넘습니다.')));
    await user.type(composer(), '422 예시');

    await user.click(sendButton());

    expect((await screen.findByRole('alert')).textContent).toBe('고정된 내용만으로 모델 컨텍스트를 넘습니다.');
    expect(composer().value).toBe('422 예시');
    expect(composer().getAttribute('aria-invalid')).toBe('true');
    expect(describedText(composer())).toEqual(['고정된 내용만으로 모델 컨텍스트를 넘습니다.']);
  });

  it('400 VALIDATION_FAILED: content 항목의 메시지를 보이고 입력을 남긴다', async () => {
    const { user, backend } = await openChat();
    backend.queuePost(() =>
      Promise.resolve(apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [{ path: 'content', message: '서버가 거부한 입력입니다.' }])),
    );
    await user.type(composer(), '400 예시');

    await user.click(sendButton());

    expect((await screen.findByRole('alert')).textContent).toBe('서버가 거부한 입력입니다.');
    expect(composer().value).toBe('400 예시');
  });

  it('400인데 content 항목이 없으면 일반 실패 안내를 보인다', async () => {
    const { user, backend } = await openChat();
    backend.queuePost(() => Promise.resolve(apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed')));
    await user.type(composer(), '400 예시');

    await user.click(sendButton());

    expect((await screen.findByRole('alert')).textContent).toBe(SEND_FAILED);
  });

  it('404(대화가 이미 삭제됨): 홈으로 이동해 "이미 삭제된 대화입니다."를 알린다', async () => {
    const { user, backend, router } = await openChat();
    backend.queuePost(() => Promise.resolve(apiErrorResponse(404, 'NOT_FOUND', 'Session not found')));
    await user.type(composer(), '삭제된 대화');

    await user.click(sendButton());

    expect(await screen.findByText('이미 삭제된 대화입니다.')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/');
  });

  it('입력을 고치면 오류 안내와 aria-invalid가 사라진다', async () => {
    const { user, backend } = await openChat();
    backend.queuePost(() => Promise.resolve(apiErrorResponse(422, 'CONTEXT_OVERFLOW', '초과')));
    await user.type(composer(), '예시');
    await user.click(sendButton());
    await screen.findByRole('alert');

    await user.type(composer(), '!');

    expect(screen.queryByRole('alert')).toBeNull();
    expect(composer().getAttribute('aria-invalid')).toBeNull();
    expect(composer().getAttribute('aria-describedby')).toBeNull();
  });

  it('보내기 전에 공유 검증으로 걸러낸다: 10000자 초과는 서버 문구로 안내하고 요청하지 않는다', async () => {
    const { backend } = await openChat();
    fireEvent.change(composer(), { target: { value: 'a'.repeat(10_001) } });

    fireEvent.click(sendButton());

    expect((await screen.findByRole('alert')).textContent).toBe('메시지는 10000자 이하로 입력하세요.');
    expect(backend.posts).toHaveLength(0);
    expect(composer().value).toHaveLength(10_001);
  });

  it('보내기 전에 공유 검증으로 걸러낸다: 허용되지 않는 문자(NUL)가 있으면 안내하고 요청하지 않는다', async () => {
    const { backend } = await openChat();
    fireEvent.change(composer(), { target: { value: '안녕\u0000하세요' } });

    fireEvent.click(sendButton());

    expect((await screen.findByRole('alert')).textContent).toBe('사용할 수 없는 문자가 포함되어 있습니다.');
    expect(backend.posts).toHaveLength(0);
  });

  it('길이 10000자는 보낸다 (경계)', async () => {
    const { backend } = await openChat();
    fireEvent.change(composer(), { target: { value: 'a'.repeat(10_000) } });

    fireEvent.click(sendButton());

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
  });
});

describe('모델 미설치 (AC33, DQ2-A)', () => {
  const NOT_INSTALLED_HINT =
    '이 대화의 모델(exaone3.5:7.8b)이 설치되어 있지 않습니다. 다른 모델을 선택하거나 터미널에서 ollama pull exaone3.5:7.8b로 설치하세요.';

  it('installed === false이면 보내기를 막고 이유(모델 이름과 pull 안내)를 aria-describedby로 연결한다. Enter와 버튼 모두 요청하지 않는다', async () => {
    const { user, backend } = await openChat({ session: { modelProfileId: UNINSTALLED_PROFILE } });
    await user.type(composer(), '미설치 모델');

    expect(isSendBlocked()).toBe(true);
    expect(describedText(sendButton())).toEqual([NOT_INSTALLED_HINT]);
    await user.click(sendButton());
    fireEvent.keyDown(composer(), { key: 'Enter' });

    expect(backend.posts).toHaveLength(0);
    expect(composer().value).toBe('미설치 모델');
  });

  it('입력창은 계속 편집할 수 있다', async () => {
    const { user } = await openChat({ session: { modelProfileId: UNINSTALLED_PROFILE } });

    await user.type(composer(), '편집 가능');

    expect(composer().value).toBe('편집 가능');
    expect(composer().hasAttribute('disabled')).toBe(false);
    expect(composer().hasAttribute('readonly')).toBe(false);
  });

  it('installed === null(Ollama 중단)이면 보낼 수 있다', async () => {
    const { user, backend } = await openChat({
      session: { modelProfileId: UNINSTALLED_PROFILE },
      models: makeModelsOllamaDown(),
    });
    await user.type(composer(), '알 수 없는 상태');

    expect(isSendBlocked()).toBe(false);
    await user.click(sendButton());

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
  });

  it('모델 목록 조회가 실패해도 보낼 수 있다', async () => {
    const { user, backend } = await openChat({
      session: { modelProfileId: UNINSTALLED_PROFILE },
      interceptApi: (request) => (request.path === '/api/models' ? apiErrorResponse(500, 'INTERNAL', 'models failed') : undefined),
    });
    await user.type(composer(), '목록 실패');

    expect(isSendBlocked()).toBe(false);
    await user.click(sendButton());

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
  });

  it('설치된 모델(installed === true)이면 막지 않는다', async () => {
    const { user } = await openChat({ models: makeModels() });
    await user.type(composer(), '설치됨');

    expect(isSendBlocked()).toBe(false);
  });

  it('헤더에서 설치된 모델로 바꾸면 곧바로 보낼 수 있게 된다', async () => {
    const { user, backend } = await openChat({ session: { modelProfileId: UNINSTALLED_PROFILE } });
    await user.type(composer(), '모델 변경');
    expect(isSendBlocked()).toBe(true);
    const select = await screen.findByRole('combobox', { name: '모델' });
    await waitFor(() => {
      expect(select.hasAttribute('disabled')).toBe(false);
    });

    await user.selectOptions(select, 'qwen3-8b');

    await waitFor(() => {
      expect(isSendBlocked()).toBe(false);
    });
    await user.click(sendButton());
    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
  });
});

describe('키 입력 (AC34, DQ4-A)', () => {
  it('Enter는 보낸다 (줄바꿈이 들어가지 않는다)', async () => {
    const { user, backend } = await openChat();
    await user.type(composer(), '엔터로 전송{Enter}');

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    expect(backend.posts[0]?.request.body).toEqual({ content: '엔터로 전송' });
    await waitFor(() => {
      expect(composer().value).toBe('');
    });
  });

  it('Shift+Enter는 줄바꿈이며 보내지 않는다', async () => {
    const { user, backend } = await openChat();

    await user.type(composer(), '첫 줄{Shift>}{Enter}{/Shift}둘째 줄');

    expect(composer().value).toBe('첫 줄\n둘째 줄');
    expect(backend.posts).toHaveLength(0);
  });

  it('IME 조합 중(isComposing)의 Enter는 보내지 않고 기본 동작도 막지 않는다', async () => {
    const { user, backend } = await openChat();
    await user.type(composer(), '한글');

    const notPrevented = fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true });

    expect(notPrevented).toBe(true);
    expect(backend.posts).toHaveLength(0);
    expect(composer().value).toBe('한글');
  });

  it('keyCode 229(Safari의 조합 확정 Enter)도 보내지 않는다', async () => {
    const { user, backend } = await openChat();
    await user.type(composer(), '한글');

    const notPrevented = fireEvent.keyDown(composer(), { key: 'Enter', keyCode: 229 });

    expect(notPrevented).toBe(true);
    expect(backend.posts).toHaveLength(0);
  });

  it('조합이 끝난 뒤의 Enter는 보낸다', async () => {
    const { user, backend } = await openChat();
    await user.type(composer(), '한글');
    fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true });
    expect(backend.posts).toHaveLength(0);

    fireEvent.keyDown(composer(), { key: 'Enter', isComposing: false, keyCode: 13 });

    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
  });

  it('거친 포인터(터치) 기기에서는 Enter가 줄바꿈이고 보내기는 버튼으로만 한다', async () => {
    installCoarsePointer();
    const { user, backend } = await openChat();

    await user.type(composer(), '터치{Enter}둘째 줄');

    expect(composer().value).toBe('터치\n둘째 줄');
    expect(backend.posts).toHaveLength(0);
    await user.click(sendButton());
    await waitFor(() => {
      expect(backend.posts).toHaveLength(1);
    });
    expect(backend.posts[0]?.request.body).toEqual({ content: '터치\n둘째 줄' });
  });

  it('보내는 동안(응답 생성 중) Enter를 눌러도 두 번째 요청은 없다', async () => {
    const { user, backend } = await openChat();
    await user.type(composer(), '첫 메시지{Enter}');
    await backend.nextStream(0);

    await user.type(composer(), '둘째 메시지{Enter}');

    expect(backend.posts).toHaveLength(1);
    expect(composer().value).toBe('둘째 메시지');
  });
});
