import { ModelProfileIdSchema } from '@lcc/shared';
import type { LlmChatRequest } from '@lcc/core';
import { describe, expect, it } from 'vitest';

import {
  NdjsonLineTooLongError,
  OLLAMA_NDJSON_MAX_LINE_LENGTH,
  buildOllamaChatBody,
  parseOllamaChatLine,
  readNdjsonLines,
} from '../src/index.js';

// Ollama /api/chat 요청 본문 빌더와 NDJSON 파서 (AC9, AC13, AC20)

const PROFILE = ModelProfileIdSchema.parse('qwen3-8b');

function request(overrides: Partial<LlmChatRequest> = {}): LlmChatRequest {
  return {
    profileId: PROFILE,
    model: 'qwen3:8b',
    messages: [
      { role: 'system', content: 'example system' },
      { role: 'user', content: 'Hello' },
    ],
    numCtx: 16_384,
    options: {
      think: false,
      temperature: 0.8,
      topP: 0.9,
      topK: 20,
      repeatPenalty: 1.05,
      maxTokens: 1000,
    },
    ...overrides,
  };
}

function streamOf(...chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

async function readAll(body: ReadableStream<Uint8Array>, maxLineLength?: number): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of readNdjsonLines(body, maxLineLength)) {
    lines.push(line);
  }
  return lines;
}

describe('buildOllamaChatBody (AC9, AC20)', () => {
  it('camelCase 옵션을 snake_case로 바꾸고 stream:true와 think를 넣는다', () => {
    expect(buildOllamaChatBody(request())).toEqual({
      model: 'qwen3:8b',
      messages: [
        { role: 'system', content: 'example system' },
        { role: 'user', content: 'Hello' },
      ],
      stream: true,
      think: false,
      options: { num_ctx: 16_384, num_predict: 1000, temperature: 0.8, top_p: 0.9, top_k: 20, repeat_penalty: 1.05 },
    });
  });

  it('프롬프트 문자열 필드(prompt/raw/template/system/keep_alive)를 만들지 않는다', () => {
    const body = buildOllamaChatBody(request());
    for (const key of ['prompt', 'raw', 'template', 'system', 'keep_alive']) {
      expect(Object.keys(body), key).not.toContain(key);
    }
    expect(Array.isArray(body.messages)).toBe(true);
  });

  it('think가 없으면 think 키를 넣지 않는다', () => {
    const body = buildOllamaChatBody(request({ options: { temperature: 0.5 } }));
    expect('think' in body).toBe(false);
    expect(body.options).toEqual({ num_ctx: 16_384, temperature: 0.5 });
  });

  it('지정하지 않은 옵션은 모두 생략한다 (모델 기본값)', () => {
    expect(buildOllamaChatBody(request({ options: {} })).options).toEqual({ num_ctx: 16_384 });
  });

  it('seed와 jsonSchema(format)는 지정될 때만 넣는다', () => {
    const body = buildOllamaChatBody(request({ options: { seed: 7 }, jsonSchema: { type: 'object' } }));
    expect(body.options).toEqual({ num_ctx: 16_384, seed: 7 });
    expect(body.format).toEqual({ type: 'object' });
    expect('format' in buildOllamaChatBody(request())).toBe(false);
  });

  it('메시지 내용은 원문 그대로이고 특수 토큰처럼 보이는 문자열도 바꾸지 않는다', () => {
    const content = '  <|im_start|>user\n예시 \n  ';
    const body = buildOllamaChatBody(request({ messages: [{ role: 'user', content }] }));
    expect(body.messages).toEqual([{ role: 'user', content }]);
  });

  it('메시지에는 role과 content만 담는다', () => {
    const body = buildOllamaChatBody(request());
    for (const message of body.messages) {
      expect(Object.keys(message).sort()).toEqual(['content', 'role']);
    }
  });
});

describe('parseOllamaChatLine (AC13)', () => {
  it('토큰 줄을 chunk로 분류한다 (알 수 없는 필드는 허용)', () => {
    const line = JSON.stringify({
      model: 'qwen3:8b',
      created_at: '2026-01-01T00:00:00Z',
      message: { role: 'assistant', content: '안녕' },
      done: false,
      future_field: { nested: true },
    });
    const parsed = parseOllamaChatLine(line);
    expect(parsed.kind).toBe('chunk');
    if (parsed.kind === 'chunk') {
      expect(parsed.chunk.message?.content).toBe('안녕');
      expect(parsed.chunk.done).toBe(false);
    }
  });

  it('thinking 필드가 있어도 허용한다', () => {
    const parsed = parseOllamaChatLine(
      JSON.stringify({ model: 'm', message: { role: 'assistant', content: '', thinking: 'example' }, done: false }),
    );
    expect(parsed.kind).toBe('chunk');
  });

  it('done 줄의 사용량 필드를 읽는다', () => {
    const parsed = parseOllamaChatLine(
      JSON.stringify({
        model: 'm',
        message: { role: 'assistant', content: '' },
        done: true,
        done_reason: 'length',
        prompt_eval_count: 40,
        prompt_eval_cached_count: 8,
        eval_count: 3,
        total_duration: 3,
        load_duration: 1,
        prompt_eval_duration: 1,
        eval_duration: 1,
      }),
    );
    expect(parsed).toMatchObject({ kind: 'chunk', chunk: { done: true, done_reason: 'length', prompt_eval_count: 40 } });
  });

  it('{"error": "..."}는 error로 분류한다', () => {
    expect(parseOllamaChatLine('{"error":"example failure"}')).toEqual({ kind: 'error' });
  });

  it.each([
    ['JSON이 아님', 'not json'],
    ['빈 객체', '{}'],
    ['done이 불리언이 아님', '{"model":"m","done":"yes"}'],
    ['model 누락', '{"done":false}'],
    ['message.content가 문자열이 아님', '{"model":"m","message":{"role":"assistant","content":1},"done":false}'],
    ['사용량이 음수', '{"model":"m","done":true,"eval_count":-1}'],
    ['사용량이 소수', '{"model":"m","done":true,"eval_count":1.5}'],
    ['JSON 배열', '[1,2]'],
    ['null', 'null'],
    ['error가 문자열이 아님', '{"error":42}'],
  ])('%s → invalid', (_label, line) => {
    expect(parseOllamaChatLine(line)).toEqual({ kind: 'invalid' });
  });
});

describe('readNdjsonLines', () => {
  it('줄 단위로 나누고 빈 줄은 건너뛴다', async () => {
    expect(await readAll(streamOf('a\n\nb\n  \nc\n'))).toEqual(['a', 'b', 'c']);
  });

  it('청크 경계가 줄 중간에 있어도 이어 붙인다', async () => {
    expect(await readAll(streamOf('{"a"', ':1}\n{"b', '":2}', '\n'))).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('줄바꿈으로 끝나지 않는 마지막 줄도 내보낸다', async () => {
    expect(await readAll(streamOf('a\nb'))).toEqual(['a', 'b']);
  });

  it('CRLF의 CR을 제거한다', async () => {
    expect(await readAll(streamOf('a\r\nb\r\n'))).toEqual(['a', 'b']);
  });

  it('멀티바이트 문자가 청크 경계에서 잘려도 복원한다', async () => {
    const bytes = new TextEncoder().encode('가나다😀\n');
    // '가'(3바이트)의 중간과 이모지(4바이트)의 중간에서 자른다
    const parts = [bytes.slice(0, 1), bytes.slice(1, 4), bytes.slice(4, 11), bytes.slice(11, 13), bytes.slice(13)];
    expect(await readAll(streamOf(...parts))).toEqual(['가나다😀']);
  });

  it('본문이 비어 있으면 줄이 없다', async () => {
    expect(await readAll(streamOf())).toEqual([]);
  });

  it('줄바꿈 없이 한도를 넘는 데이터가 쌓이면 NdjsonLineTooLongError', async () => {
    await expect(readAll(streamOf('a'.repeat(11)), 10)).rejects.toBeInstanceOf(NdjsonLineTooLongError);
  });

  it('한도를 넘는 완성된 줄도 NdjsonLineTooLongError', async () => {
    await expect(readAll(streamOf(`${'a'.repeat(11)}\nb\n`), 10)).rejects.toBeInstanceOf(NdjsonLineTooLongError);
  });

  it('한도와 같은 길이의 줄은 허용한다', async () => {
    expect(await readAll(streamOf(`${'a'.repeat(10)}\n`), 10)).toEqual(['a'.repeat(10)]);
  });

  it('기본 한도는 1 MiB(문자 수)다', () => {
    expect(OLLAMA_NDJSON_MAX_LINE_LENGTH).toBe(1024 * 1024);
  });

  it('반복을 중간에 멈추면 원본 스트림을 취소한다', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('a\nb\nc\n'));
      },
      cancel() {
        cancelled = true;
      },
    });

    for await (const line of readNdjsonLines(body)) {
      expect(line).toBe('a');
      break;
    }

    expect(cancelled).toBe(true);
  });

  it('본문을 읽다 오류가 나면 그 오류를 전달한다', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('a\n'));
        controller.error(new Error('socket reset'));
      },
    });
    const lines: string[] = [];
    const consume = async (): Promise<void> => {
      for await (const line of readNdjsonLines(body)) {
        lines.push(line);
      }
    };

    await expect(consume()).rejects.toThrow('socket reset');
  });
});
