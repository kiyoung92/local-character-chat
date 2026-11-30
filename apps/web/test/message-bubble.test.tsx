import { GENERATION_ERROR_CODES, MESSAGE_STATUSES, generationErrorMessage } from '@lcc/shared';
import type { MacroValues, SessionMessage } from '@lcc/shared';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MessageBubble } from '../src/features/sessions/chat/MessageBubble';

import { makeSessionMessage } from './support';

// 메시지 말풍선 상태별 표시 (AC27 길이 안내, AC28 실패, AC35 상태 전체)

const MACROS: MacroValues = { char: '예시 캐릭터', user: '예시 사용자' };

function renderBubble(message: SessionMessage, overrides: { readonly modelName?: string | null; readonly showTruncatedNotice?: boolean } = {}) {
  const result = render(
    <ol>
      <MessageBubble
        message={message}
        speaker={message.role === 'assistant' ? MACROS.char : MACROS.user}
        macroValues={MACROS}
        modelName={overrides.modelName ?? null}
        showTruncatedNotice={overrides.showTruncatedNotice ?? false}
      />
    </ol>,
  );
  const item = screen.getByRole('listitem');
  return { ...result, item, within: within(item) };
}

describe('complete', () => {
  it('본문과 화자 이름을 보이고 data-status=complete이며 aria-busy가 없다', () => {
    const { item, within: scope } = renderBubble(makeSessionMessage({ content: '안녕하세요', status: 'complete', finishReason: 'stop' }));

    expect(scope.getByText('예시 캐릭터')).toBeTruthy();
    expect(scope.getByText('안녕하세요')).toBeTruthy();
    expect(item.dataset['status']).toBe('complete');
    expect(item.getAttribute('aria-busy')).toBeNull();
  });

  it('finishReason이 length일 때만 길이 한도 안내를 보인다 (stop, null에서는 없다)', () => {
    const length = renderBubble(makeSessionMessage({ content: '잘린 응답', finishReason: 'length' }));
    expect(length.within.getByText('최대 길이에 도달해 응답이 끝났습니다.')).toBeTruthy();
    length.unmount();

    const stop = renderBubble(makeSessionMessage({ content: '끝난 응답', finishReason: 'stop' }));
    expect(stop.within.queryByText('최대 길이에 도달해 응답이 끝났습니다.')).toBeNull();
    stop.unmount();

    const none = renderBubble(makeSessionMessage({ content: '사용자 말', role: 'user', finishReason: null }));
    expect(none.within.queryByText('최대 길이에 도달해 응답이 끝났습니다.')).toBeNull();
  });

  it('사용자 메시지는 사용자 이름을 화자로 보인다', () => {
    const { within: scope } = renderBubble(makeSessionMessage({ role: 'user', content: '나의 말' }));

    expect(scope.getByText('예시 사용자')).toBeTruthy();
    expect(scope.getByText('나의 말')).toBeTruthy();
  });

  it('본문은 {{char}}/{{user}}를 표시 시점에 치환하고 HTML이 아니라 텍스트로 그리며 줄바꿈을 유지한다', () => {
    const { item, within: scope } = renderBubble(makeSessionMessage({ content: '{{user}}님, <b>안녕</b>\n둘째 줄 {{CHAR}}' }));

    const body = scope.getByText(/예시 사용자님/);
    expect(body.textContent).toBe('예시 사용자님, <b>안녕</b>\n둘째 줄 예시 캐릭터');
    expect(body.className).toContain('whitespace-pre-wrap');
    expect(item.querySelector('b')).toBeNull();
  });
});

describe('streaming', () => {
  it('첫 토큰 전에는 "응답을 생성하는 중…"을 보이고 aria-busy=true이다', () => {
    const { item, within: scope } = renderBubble(makeSessionMessage({ status: 'streaming', content: '' }));

    expect(scope.getByText('응답을 생성하는 중…')).toBeTruthy();
    expect(item.getAttribute('aria-busy')).toBe('true');
    expect(item.dataset['status']).toBe('streaming');
  });

  it('토큰이 있으면 자리표시자 대신 본문을 보이고 계속 aria-busy이다', () => {
    const { item, within: scope } = renderBubble(makeSessionMessage({ status: 'streaming', content: '쓰는 중' }));

    expect(scope.getByText('쓰는 중')).toBeTruthy();
    expect(scope.queryByText('응답을 생성하는 중…')).toBeNull();
    expect(item.getAttribute('aria-busy')).toBe('true');
  });
});

describe('failed (AC28)', () => {
  it.each(GENERATION_ERROR_CODES)('실패 코드 %s: "응답 실패" 라벨과 코드별 안내를 보인다 (색만으로 구분하지 않는다)', (code) => {
    const { item, within: scope } = renderBubble(makeSessionMessage({ status: 'failed', content: '', errorCode: code }), { modelName: 'qwen3:8b' });

    expect(scope.getByText('응답 실패')).toBeTruthy();
    expect(scope.getByText(generationErrorMessage(code, 'qwen3:8b'))).toBeTruthy();
    expect(item.dataset['status']).toBe('failed');
    expect(item.getAttribute('aria-busy')).toBeNull();
  });

  it('코드별 안내 문구 (한국어)', () => {
    const expected: Readonly<Record<(typeof GENERATION_ERROR_CODES)[number], string>> = {
      ollama_unavailable: 'Ollama에 연결할 수 없어 응답을 만들지 못했습니다. Ollama가 실행 중인지 확인하세요.',
      model_not_installed: '모델 qwen3:8b이(가) 설치되어 있지 않습니다. `ollama pull qwen3:8b`로 설치하거나 다른 모델을 선택하세요.',
      timeout: '응답 시간이 초과되었습니다.',
      interrupted: '서버가 다시 시작되어 응답이 중단되었습니다.',
      internal: '응답을 만드는 중 오류가 발생했습니다.',
    };
    for (const code of GENERATION_ERROR_CODES) {
      const { within: scope, unmount } = renderBubble(makeSessionMessage({ status: 'failed', errorCode: code }), { modelName: 'qwen3:8b' });
      expect(scope.getByText(expected[code]), code).toBeTruthy();
      unmount();
    }
  });

  it('부분 응답이 있으면 안내 아래에 함께 보인다', () => {
    const { within: scope } = renderBubble(makeSessionMessage({ status: 'failed', content: '여기까지 받은 내용', errorCode: 'timeout' }));

    expect(scope.getByText('여기까지 받은 내용')).toBeTruthy();
    expect(scope.getByText('응답 시간이 초과되었습니다.')).toBeTruthy();
  });

  it('errorCode가 null이면 internal 안내를 보인다', () => {
    const { within: scope } = renderBubble(makeSessionMessage({ status: 'failed', errorCode: null }));

    expect(scope.getByText('응답을 만드는 중 오류가 발생했습니다.')).toBeTruthy();
  });

  it('model_not_installed인데 모델 이름을 모르면 "이 대화의 모델"로 안내한다', () => {
    const { within: scope } = renderBubble(makeSessionMessage({ status: 'failed', errorCode: 'model_not_installed' }), { modelName: null });

    expect(scope.getByText(/^이 대화의 모델이 설치되어 있지 않습니다/)).toBeTruthy();
  });
});

describe('cancelled (D2)', () => {
  it('내용이 비어 있으면 "응답이 중단되었습니다"만 보인다', () => {
    const { item, within: scope } = renderBubble(makeSessionMessage({ status: 'cancelled', content: '' }));

    expect(scope.getByText('응답이 중단되었습니다')).toBeTruthy();
    expect(scope.queryByText('중단됨')).toBeNull();
    expect(item.dataset['status']).toBe('cancelled');
  });

  it('내용이 있으면 "중단됨" 라벨과 부분 내용을 보인다', () => {
    const { within: scope } = renderBubble(makeSessionMessage({ status: 'cancelled', content: '중간까지의 응답' }));

    expect(scope.getByText('중단됨')).toBeTruthy();
    expect(scope.getByText('중간까지의 응답')).toBeTruthy();
    expect(scope.queryByText('응답이 중단되었습니다')).toBeNull();
  });
});

describe('blocked', () => {
  it('내용 대신 중립 안내만 보인다 (내용이 있어도 표시하지 않는다)', () => {
    const { item, within: scope } = renderBubble(makeSessionMessage({ status: 'blocked', content: '표시되면 안 되는 내용' }));

    expect(scope.getByText('표시할 수 없는 응답입니다.')).toBeTruthy();
    expect(scope.queryByText('표시되면 안 되는 내용')).toBeNull();
    expect(item.dataset['status']).toBe('blocked');
  });
});

describe('모든 상태 (AC35)', () => {
  it.each(MESSAGE_STATUSES)('상태 %s를 오류 없이 그린다 (assertNever에 걸리지 않는다)', (status) => {
    const { item } = renderBubble(makeSessionMessage({ status, content: '내용' }));

    expect(item.dataset['status']).toBe(status);
  });

  it('상태 목록이 5개 그대로이다 (새 상태가 생기면 이 테스트가 먼저 알려 준다)', () => {
    expect([...MESSAGE_STATUSES].sort()).toEqual(['blocked', 'cancelled', 'complete', 'failed', 'streaming']);
  });
});

describe('D13 제외 안내 (AC26)', () => {
  it('showTruncatedNotice일 때만 role=status로 정확한 문구를 이 말풍선 안에 보인다', () => {
    const shown = renderBubble(makeSessionMessage({ content: '응답' }), { showTruncatedNotice: true });
    const notice = shown.within.getByRole('status');
    expect(notice.textContent).toBe('오래된 대화 일부가 문맥에서 제외되었습니다');
    shown.unmount();

    const hidden = renderBubble(makeSessionMessage({ content: '응답' }), { showTruncatedNotice: false });
    expect(hidden.within.queryByRole('status')).toBeNull();
  });
});
