import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { HEALTH_REFETCH_INTERVAL_MS } from '../src/api/health';
import { StatusPage } from '../src/features/status/StatusPage';
import { asButton, failWithNetworkError, healthResponse, parentOf, renderWithQuery, respondWith, stubFetch } from './support';
import type { FetchStep } from './support';

// AC11: 상태 페이지의 모든 상태 (정상, 저하, 503 중단, 네트워크/프록시/스키마 오류, 새로고침)

async function renderLoaded(...steps: readonly FetchStep[]) {
  const fetchMock = stubFetch(...steps);
  const view = renderWithQuery(<StatusPage />);
  await screen.findByText('필수 구성 요소');
  return { fetchMock, view };
}

function rowFor(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { level: 4, name });
  const row = heading.closest('li');
  if (row === null) {
    throw new Error(`row for ${name} not found`);
  }
  return row;
}

// Ollama 모델 표에서 해당 모델 이름이 있는 행을 찾는다
function modelRow(ollama: HTMLElement, model: string): HTMLElement {
  const row = within(ollama)
    .getAllByRole('row')
    .find((candidate) => within(candidate).queryByText(model) !== null);
  if (row === undefined) {
    throw new Error(`model row for ${model} not found`);
  }
  return row;
}

describe('StatusPage: 정상 (200 ok)', () => {
  it('로딩 중에는 안내 문구를 보여주고 빈 화면이 아니다', () => {
    stubFetch(() => new Promise(() => undefined));

    renderWithQuery(<StatusPage />);

    expect(screen.getByText('상태를 확인하는 중…')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: '시스템 상태' })).toBeTruthy();
  });

  it('전체 상태와 컴포넌트별 행을 보여준다', async () => {
    await renderLoaded(respondWith(healthResponse()));

    expect(within(parentOf(screen.getByText('전체 상태'))).getByText('정상')).toBeTruthy();
    for (const name of ['PostgreSQL', 'Kafka', 'Ollama']) {
      const row = rowFor(name);
      expect(within(row).getByText('정상')).toBeTruthy();
    }
    expect(within(rowFor('PostgreSQL')).getByText('3 ms')).toBeTruthy();
    expect(within(rowFor('Kafka')).getByText('12 ms')).toBeTruthy();
  });

  it('Ollama 버전과 모델의 설치 여부, 기본 모델 표시를 보여준다', async () => {
    await renderLoaded(respondWith(healthResponse()));

    const ollama = rowFor('Ollama');
    expect(within(ollama).getByText('0.30.1')).toBeTruthy();
    const qwen = modelRow(ollama, 'qwen3:8b');
    expect(within(qwen).getByText('기본')).toBeTruthy();
    expect(within(qwen).getByText('설치됨')).toBeTruthy();
    expect(within(qwen).getByText('채팅')).toBeTruthy();
    const exaone = modelRow(ollama, 'exaone3.5:7.8b');
    expect(within(exaone).getByText('미설치')).toBeTruthy();
    expect(within(exaone).queryByText('기본')).toBeNull();
    expect(within(modelRow(ollama, 'bge-m3')).getByText('임베딩')).toBeTruthy();
  });

  it('선택 기능(리랭커, 이미지 생성기)의 상태와 설명을 보여준다', async () => {
    await renderLoaded(respondWith(healthResponse()));

    const reranker = rowFor('리랭커');
    expect(within(reranker).getByText('비활성')).toBeTruthy();
    expect(within(reranker).getByText('noop')).toBeTruthy();
    const image = rowFor('이미지 생성기');
    expect(within(image).getByText('미설치')).toBeTruthy();
    expect(within(image).getByText(/run make setup/)).toBeTruthy();
  });

  it('마지막 확인 시각을 time 요소로 보여준다', async () => {
    const { view } = await renderLoaded(respondWith(healthResponse()));

    const time = view.container.querySelector('time');
    expect(time?.getAttribute('datetime')).toBe('2026-11-29T03:04:05.000Z');
    expect(screen.getByText(/마지막 확인:/)).toBeTruthy();
  });

  it('/api/health를 JSON Accept 헤더로 호출한다', async () => {
    const { fetchMock } = await renderLoaded(respondWith(healthResponse()));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/health');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({ Accept: 'application/json' });
  });

  it('전체 상태 영역은 aria-live=polite이고 오류가 없으면 alert가 없다', async () => {
    const { view } = await renderLoaded(respondWith(healthResponse()));

    expect(view.container.querySelector('[aria-live="polite"]')).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('상태 배지는 색이 아닌 텍스트 라벨을 가진다', async () => {
    await renderLoaded(respondWith(healthResponse()));
    expect(screen.getAllByText('정상').length).toBeGreaterThanOrEqual(4);
  });
});

describe('StatusPage: 일부 기능 저하 (200 degraded)', () => {
  it('Kafka down이면 전체는 "일부 기능 저하"이고 Kafka 행에 오류를 텍스트로 보여준다', async () => {
    await renderLoaded(
      respondWith(
        healthResponse({
          status: 'degraded',
          kafka: { status: 'down', latencyMs: 2001, error: { code: 'CONNECTION_FAILED', message: 'kafka: connection failed' } },
        }),
      ),
    );

    expect(screen.getByText('일부 기능 저하')).toBeTruthy();
    const kafka = rowFor('Kafka');
    expect(within(kafka).getByText('중단')).toBeTruthy();
    expect(within(kafka).getByText('연결 실패 (CONNECTION_FAILED): kafka: connection failed')).toBeTruthy();
    expect(within(kafka).getByText('2001 ms')).toBeTruthy();
    // 다른 컴포넌트는 정상으로 남는다
    expect(within(rowFor('PostgreSQL')).getByText('정상')).toBeTruthy();
  });

  it('Ollama가 down이면 모델 목록 대신 오류를 보여준다', async () => {
    await renderLoaded(
      respondWith(
        healthResponse({
          status: 'degraded',
          ollama: { status: 'down', latencyMs: 2000, error: { code: 'TIMEOUT', message: 'ollama: health check timed out' } },
        }),
      ),
    );

    const ollama = rowFor('Ollama');
    expect(within(ollama).getByText('응답 시간 초과 (TIMEOUT): ollama: health check timed out')).toBeTruthy();
    expect(within(ollama).queryByRole('table')).toBeNull();
  });

  it('기본 모델이 설치되지 않았으면 해당 모델을 "미설치"와 "기본"으로 표시한다', async () => {
    const base = healthResponse();
    const ollama = base.components.ollama;
    if (ollama.status !== 'up') {
      throw new Error('fixture must be up');
    }
    await renderLoaded(
      respondWith(
        healthResponse({
          status: 'degraded',
          ollama: { ...ollama, models: ollama.models.map((model) => (model.profileId === 'qwen3-8b' ? { ...model, installed: false } : model)) },
        }),
      ),
    );

    const qwen = modelRow(rowFor('Ollama'), 'qwen3:8b');
    expect(within(qwen).getByText('미설치')).toBeTruthy();
    expect(within(qwen).getByText('기본')).toBeTruthy();
    expect(screen.getByText('일부 기능 저하')).toBeTruthy();
  });

  it('설정된 Ollama 모델이 없으면 안내 문구를 보여준다', async () => {
    const base = healthResponse();
    if (base.components.ollama.status !== 'up') {
      throw new Error('fixture must be up');
    }
    await renderLoaded(respondWith(healthResponse({ ollama: { ...base.components.ollama, models: [] } })));

    expect(screen.getByText('설정된 Ollama 모델이 없습니다.')).toBeTruthy();
  });
});

describe('StatusPage: 중단 (503 down)', () => {
  it('503 응답의 본문을 오류가 아니라 상태로 보여준다', async () => {
    await renderLoaded(
      respondWith(
        healthResponse({
          status: 'down',
          postgres: { status: 'down', latencyMs: 5, error: { code: 'CONNECTION_FAILED', message: 'postgres: connection failed' } },
        }),
        503,
      ),
    );

    expect(screen.getByText('전체 상태').parentElement?.textContent).toContain('중단');
    expect(within(rowFor('PostgreSQL')).getByText('연결 실패 (CONNECTION_FAILED): postgres: connection failed')).toBeTruthy();
    // 연결 오류 알림은 뜨지 않는다
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('StatusPage: 오류 상태 (빈 화면 금지)', () => {
  it('네트워크 오류면 "API에 연결할 수 없습니다"를 alert로 보여주고 마지막 시도 시각을 표시한다', async () => {
    stubFetch(failWithNetworkError);

    renderWithQuery(<StatusPage />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('API에 연결할 수 없습니다')).toBeTruthy();
    expect(within(alert).getByText(/API 서버가 실행 중인지 확인해 주세요/)).toBeTruthy();
    expect(within(alert).getByText(/마지막 시도:/)).toBeTruthy();
    expect(screen.queryByText('필수 구성 요소')).toBeNull();
    expect(screen.queryByText('상태를 확인하는 중…')).toBeNull();
  });

  it('프록시 502(text/plain, ApiError 아님)도 "API에 연결할 수 없습니다"이며 HTTP 상태를 알린다', async () => {
    stubFetch(() => Promise.resolve(new Response('Bad Gateway', { status: 502, headers: { 'content-type': 'text/plain' } })));

    renderWithQuery(<StatusPage />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('API에 연결할 수 없습니다')).toBeTruthy();
    expect(within(alert).getByText(/HTTP 502/)).toBeTruthy();
  });

  it('프록시 504, 빈 본문도 같은 방식으로 처리한다', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 504 })));

    renderWithQuery(<StatusPage />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('API에 연결할 수 없습니다')).toBeTruthy();
    expect(within(alert).getByText(/HTTP 504/)).toBeTruthy();
  });

  it('ApiError 본문이 있는 오류는 "서버 오류가 발생했습니다"와 코드를 보여준다', async () => {
    stubFetch(respondWith({ error: { code: 'RESPONSE_VALIDATION_FAILED', message: 'Response validation failed' } }, 500));

    renderWithQuery(<StatusPage />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('서버 오류가 발생했습니다')).toBeTruthy();
    expect(within(alert).getByText('HTTP 500 · RESPONSE_VALIDATION_FAILED: Response validation failed')).toBeTruthy();
  });

  it('200이지만 스키마와 다르면 "응답 형식이 올바르지 않습니다"다', async () => {
    stubFetch(respondWith({ status: 'ok', unexpected: true }));

    renderWithQuery(<StatusPage />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('응답 형식이 올바르지 않습니다')).toBeTruthy();
    expect(screen.queryByText('필수 구성 요소')).toBeNull();
  });

  it('200이지만 JSON이 아니어도 "응답 형식이 올바르지 않습니다"다', async () => {
    stubFetch(() => Promise.resolve(new Response('<html>not json</html>', { status: 200, headers: { 'content-type': 'text/html' } })));

    renderWithQuery(<StatusPage />);

    expect(await screen.findByText('응답 형식이 올바르지 않습니다')).toBeTruthy();
  });

  it('알 수 없는 상태 값이 와도 빈 화면 대신 스키마 오류를 보여준다', async () => {
    stubFetch(respondWith({ ...healthResponse(), status: 'healthy' }));

    renderWithQuery(<StatusPage />);

    expect(await screen.findByText('응답 형식이 올바르지 않습니다')).toBeTruthy();
  });
});

describe('StatusPage: 새로고침과 복구', () => {
  it('새로고침 버튼을 누르면 다시 요청하고, 요청 중에는 비활성화되며 "확인 중…"을 보여준다', async () => {
    const user = userEvent.setup();
    let release: () => void = () => undefined;
    const slow = new Promise<Response>((resolve) => {
      release = () => {
        resolve(new Response(JSON.stringify(healthResponse()), { status: 200, headers: { 'content-type': 'application/json' } }));
      };
    });
    const { fetchMock } = await renderLoaded(respondWith(healthResponse()), () => slow);

    const button = asButton(screen.getByRole('button', { name: '새로고침' }));
    expect(button.disabled).toBe(false);
    await user.click(button);

    const busy = asButton(await screen.findByRole('button', { name: '확인 중…' }));
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    release();
    const done = asButton(await screen.findByRole('button', { name: '새로고침' }));
    expect(done.disabled).toBe(false);
  });

  it('새로고침 결과가 화면에 반영된다 (ok -> degraded)', async () => {
    const user = userEvent.setup();
    await renderLoaded(
      respondWith(healthResponse()),
      respondWith(
        healthResponse({
          status: 'degraded',
          kafka: { status: 'down', latencyMs: 2000, error: { code: 'TIMEOUT', message: 'kafka: health check timed out' } },
        }),
      ),
    );
    expect(screen.queryByText('일부 기능 저하')).toBeNull();

    await user.click(screen.getByRole('button', { name: '새로고침' }));

    expect(await screen.findByText('일부 기능 저하')).toBeTruthy();
    expect(within(rowFor('Kafka')).getByText('응답 시간 초과 (TIMEOUT): kafka: health check timed out')).toBeTruthy();
  });

  it('API가 꺼져 오류였다가 새로고침으로 복구되면 오류 알림이 사라진다', async () => {
    const user = userEvent.setup();
    stubFetch(failWithNetworkError, respondWith(healthResponse()));
    renderWithQuery(<StatusPage />);
    expect(await screen.findByText('API에 연결할 수 없습니다')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '새로고침' }));

    expect(await screen.findByText('필수 구성 요소')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('이전에 성공한 데이터가 있으면 이후 실패해도 그 데이터를 유지하고 안내한다', async () => {
    const user = userEvent.setup();
    await renderLoaded(respondWith(healthResponse()), failWithNetworkError);

    await user.click(screen.getByRole('button', { name: '새로고침' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('API에 연결할 수 없습니다')).toBeTruthy();
    expect(within(alert).getByText('아래는 마지막으로 성공한 응답입니다.')).toBeTruthy();
    // 마지막 성공 응답의 행이 그대로 보인다
    expect(screen.getByText('필수 구성 요소')).toBeTruthy();
    expect(within(rowFor('PostgreSQL')).getByText('정상')).toBeTruthy();
  });

  it('데이터가 없는 오류 상태에는 "마지막으로 성공한 응답" 안내가 없다', async () => {
    stubFetch(failWithNetworkError);
    renderWithQuery(<StatusPage />);

    await screen.findByRole('alert');

    expect(screen.queryByText('아래는 마지막으로 성공한 응답입니다.')).toBeNull();
  });
});

describe('StatusPage: 오래된 응답 표시 (stale)', () => {
  const STALE_TEXT = '이전 응답 (오래됨)';

  function root(container: HTMLElement): HTMLElement {
    const section = container.querySelector<HTMLElement>('section[data-stale]');
    if (section === null) {
      throw new Error('status page root not found');
    }
    return section;
  }

  it('정상 로딩 직후에는 stale 태그와 stale 표시(data-stale)가 없다', async () => {
    const { view } = await renderLoaded(respondWith(healthResponse()));

    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    expect(root(view.container).getAttribute('data-stale')).toBe('false');
    expect(view.container.querySelector('[data-slot="stale-tag"]')).toBeNull();
  });

  it('503 down 응답(상태 데이터)은 오류가 아니므로 stale이 아니다', async () => {
    const { view } = await renderLoaded(
      respondWith(
        healthResponse({
          status: 'down',
          postgres: { status: 'down', latencyMs: 5, error: { code: 'CONNECTION_FAILED', message: 'postgres: connection failed' } },
        }),
        503,
      ),
    );

    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    expect(root(view.container).getAttribute('data-stale')).toBe('false');
  });

  it('성공 뒤에 오류가 나면 data-stale 표시와 텍스트 태그가 전체 상태 배지 뒤에 나타난다 (aria-live 안)', async () => {
    const user = userEvent.setup();
    const { view } = await renderLoaded(respondWith(healthResponse()), failWithNetworkError);

    await user.click(screen.getByRole('button', { name: '새로고침' }));
    await screen.findByRole('alert');

    const tag = screen.getByText(STALE_TEXT);
    expect(tag.getAttribute('data-slot')).toBe('stale-tag');
    expect(root(view.container).getAttribute('data-stale')).toBe('true');
    // 하위 요소의 stale 테두리 스타일(group-data-[stale=true])이 동작하려면 루트가 group이어야 한다
    expect(root(view.container).classList.contains('group')).toBe(true);
    // 색이 아닌 텍스트로 알리며, 스크린 리더가 전체 상태와 함께 읽도록 aria-live 영역의 전체 상태 줄 안에 있다
    const overall = tag.closest('[data-slot="overall"]');
    expect(overall).not.toBeNull();
    expect(overall?.closest('[aria-live="polite"]')).not.toBeNull();
    const overallText = overall?.textContent ?? '';
    expect(overallText).toContain('정상');
    expect(overallText.indexOf('정상')).toBeLessThan(overallText.indexOf(STALE_TEXT));
    // 마지막 성공 응답은 그대로 보인다
    expect(within(rowFor('PostgreSQL')).getByText('정상')).toBeTruthy();
  });

  it('데이터 없이 오류만 있으면 stale 태그와 stale 표시가 없다', async () => {
    stubFetch(failWithNetworkError);
    const { container } = renderWithQuery(<StatusPage />);

    await screen.findByRole('alert');

    expect(screen.queryByText(STALE_TEXT)).toBeNull();
    expect(root(container).getAttribute('data-stale')).toBe('false');
  });

  it('오류 뒤 새로고침이 성공하면 stale 표시가 사라진다', async () => {
    const user = userEvent.setup();
    const { view } = await renderLoaded(respondWith(healthResponse()), failWithNetworkError, respondWith(healthResponse()));
    await user.click(screen.getByRole('button', { name: '새로고침' }));
    expect(await screen.findByText(STALE_TEXT)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '새로고침' }));

    await vi.waitFor(() => {
      expect(screen.queryByText(STALE_TEXT)).toBeNull();
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(root(view.container).getAttribute('data-stale')).toBe('false');
  });

  it('스키마 오류가 이전 성공 뒤에 나도 stale로 표시한다', async () => {
    const user = userEvent.setup();
    await renderLoaded(respondWith(healthResponse()), respondWith({ status: 'ok', unexpected: true }));

    await user.click(screen.getByRole('button', { name: '새로고침' }));

    expect(await screen.findByText('응답 형식이 올바르지 않습니다')).toBeTruthy();
    expect(screen.getByText(STALE_TEXT)).toBeTruthy();
  });
});

describe('StatusPage: 자동 새로고침', () => {
  it('자동 새로고침 주기는 10초다', () => {
    expect(HEALTH_REFETCH_INTERVAL_MS).toBe(10_000);
  });

  // TanStack Query의 refetchInterval은 setInterval을 쓴다. setInterval만 가짜로 만들어 시간을 흘리고,
  // 나머지(setTimeout, 스트림 읽기 등)는 실제 이벤트 루프를 그대로 쓴다.
  function useFakeInterval(): void {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  }

  async function tick(ms: number): Promise<void> {
    await act(async () => {
      vi.advanceTimersByTime(ms);
      // 요청이 끝나고 알림이 반영될 때까지 실제 이벤트 루프를 몇 턴 돌린다
      for (let turn = 0; turn < 10; turn += 1) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
      }
    });
  }

  it('10초마다 다시 요청한다', async () => {
    useFakeInterval();
    const fetchMock = stubFetch(respondWith(healthResponse()));

    renderWithQuery(<StatusPage />);
    await tick(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await tick(9_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await tick(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await tick(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('API가 꺼진 동안에도 10초 주기로 재시도해 복구를 감지한다', async () => {
    useFakeInterval();
    const fetchMock = stubFetch(failWithNetworkError, failWithNetworkError, respondWith(healthResponse()));

    renderWithQuery(<StatusPage />);
    await tick(0);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await tick(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert')).toBeTruthy();

    await tick(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('필수 구성 요소')).toBeTruthy();
  });

  it('언마운트하면 자동 새로고침이 멈춘다', async () => {
    useFakeInterval();
    const fetchMock = stubFetch(respondWith(healthResponse()));
    const { unmount } = renderWithQuery(<StatusPage />);
    await tick(0);

    unmount();
    await tick(60_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
