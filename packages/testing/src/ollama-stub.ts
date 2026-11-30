import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import { assertNever } from '@lcc/shared';

// Ollama HTTP API(/api/version, /api/tags, POST /api/chat NDJSON)를 흉내 내는 테스트용 스텁. 통합 테스트는 실제 Ollama를 쓰지 않는다.

export type OllamaStubMode =
  // 정상 응답
  | 'ok'
  // 200이지만 요청한 모델이 설치되어 있지 않음 (관련 없는 모델만 반환)
  | 'missing-model'
  // 모든 엔드포인트가 HTTP 500
  | 'http-500'
  // 200이지만 본문이 JSON이 아님
  | 'invalid-json'
  // 연결은 수락하되 응답하지 않음 (타임아웃 검증용)
  | 'hang'
  // 아래 chat-* 모드는 /api/version, /api/tags는 ok처럼 응답하고 POST /api/chat만 다르게 동작한다.
  // ok 모드의 POST /api/chat도 chat-ok와 같다.
  // 정상 NDJSON 스트림: 토큰 줄들 + done 줄 (줄 사이 지연 가능)
  | 'chat-ok'
  // POST /api/chat이 HTTP 404 (JSON 본문 {"error":"model \"<m>\" not found, ..."})
  | 'chat-missing-model'
  // 토큰 줄 몇 개 뒤에 {"error": "..."} 줄을 보내고 끝낸다
  | 'chat-error-midstream'
  // 첫 줄이 JSON이 아니다
  | 'chat-invalid-line'
  // 토큰 줄만 보내고 done 없이 스트림을 끝낸다
  | 'chat-no-done'
  // 요청을 받고 응답 헤더도 보내지 않는다 (첫 토큰 제한 시간 검증용)
  | 'chat-hang'
  // 헤더와 토큰 줄을 보낸 뒤 연결을 연 채 멈춘다 (유휴 제한 시간 검증용)
  | 'chat-stall';

export interface OllamaStubRequestRecord {
  readonly method: string;
  readonly path: string;
}

// chat-* 모드의 NDJSON 구성 (모두 기본값이 있다)
export interface OllamaStubChatOptions {
  // 토큰 줄의 content (기본 ['Hello', ' world'])
  readonly tokens?: readonly string[];
  // 줄 사이 지연 (ms, 기본 0)
  readonly lineDelayMs?: number;
  // done 줄의 done_reason (기본 'stop')
  readonly doneReason?: string;
  readonly promptEvalCount?: number;
  readonly promptEvalCachedCount?: number;
  readonly evalCount?: number;
}

export interface OllamaStubOptions {
  readonly mode?: OllamaStubMode;
  readonly chat?: OllamaStubChatOptions;
  // ok 모드에서 /api/tags가 돌려줄 모델 태그 이름
  readonly installedModels?: readonly string[];
  readonly version?: string;
}

export const DEFAULT_STUB_INSTALLED_MODELS: readonly string[] = ['qwen3:8b', 'bge-m3:latest'];
const UNRELATED_MODEL = 'stub-unrelated:latest';
const DEFAULT_STUB_VERSION = '0.0.0-stub';

async function readBody(req: IncomingMessage): Promise<string> {
  req.setEncoding('utf8');
  let text = '';
  for await (const chunk of req) {
    text += String(chunk);
  }
  return text;
}

function modelEntry(name: string): Record<string, unknown> {
  return {
    name,
    model: name,
    size: 1_000_000,
    digest: `sha256:${name.replaceAll(/[^a-z0-9]/gi, '').padEnd(64, '0')}`,
    modified_at: '2026-01-01T00:00:00Z',
  };
}

export class OllamaStub {
  // 수신한 요청 기록 (hang 모드 포함)
  readonly requests: OllamaStubRequestRecord[] = [];
  // POST /api/chat 요청 본문 (JSON.parse 결과. 파싱에 실패하면 원문 문자열)
  readonly chatBodies: unknown[] = [];

  private mode: OllamaStubMode;
  private installedModels: readonly string[];
  private chatOptions: OllamaStubChatOptions;
  private readonly version: string;
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;

  private constructor(options: OllamaStubOptions) {
    this.mode = options.mode ?? 'ok';
    this.installedModels = options.installedModels ?? DEFAULT_STUB_INSTALLED_MODELS;
    this.version = options.version ?? DEFAULT_STUB_VERSION;
    this.chatOptions = options.chat ?? {};
    this.server = createServer((req, res) => {
      this.handle(req, res);
    });
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => {
        this.sockets.delete(socket);
      });
    });
  }

  // 127.0.0.1의 임의 포트에서 스텁을 시작한다
  static async start(options: OllamaStubOptions = {}): Promise<OllamaStub> {
    const stub = new OllamaStub(options);
    await new Promise<void>((resolve, reject) => {
      stub.server.once('error', reject);
      stub.server.listen(0, '127.0.0.1', () => {
        stub.server.off('error', reject);
        resolve();
      });
    });
    return stub;
  }

  get port(): number {
    const address = this.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('OllamaStub is not listening');
    }
    const { port }: AddressInfo = address;
    return port;
  }

  get url(): string {
    return `http://127.0.0.1:${String(this.port)}`;
  }

  setMode(mode: OllamaStubMode): void {
    this.mode = mode;
  }

  setInstalledModels(names: readonly string[]): void {
    this.installedModels = names;
  }

  setChatOptions(options: OllamaStubChatOptions): void {
    this.chatOptions = options;
  }

  async close(): Promise<void> {
    // hang 모드의 미완료 연결이 close()를 막지 않도록 먼저 모두 끊는다
    for (const socket of this.sockets) {
      socket.destroy();
    }
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        if (error === undefined) {
          resolve();
        } else {
          reject(error);
        }
      });
    });
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const method = req.method ?? 'GET';
    const path = new URL(req.url ?? '/', 'http://stub.example').pathname;
    this.requests.push({ method, path });

    switch (this.mode) {
      case 'hang':
        // 응답하지 않는다. 소켓은 close()에서 정리한다.
        return;
      case 'http-500':
        this.sendJson(res, 500, { error: 'stub internal error' });
        return;
      case 'invalid-json':
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"models": [not valid json');
        return;
      case 'ok':
      case 'missing-model':
      case 'chat-ok':
      case 'chat-missing-model':
      case 'chat-error-midstream':
      case 'chat-invalid-line':
      case 'chat-no-done':
      case 'chat-hang':
      case 'chat-stall':
        this.handleRoute(method, path, req, res);
        return;
      default:
        this.sendJson(res, 500, { error: 'unknown stub mode' });
    }
  }

  private handleRoute(method: string, path: string, req: IncomingMessage, res: ServerResponse): void {
    if (method === 'GET' && path === '/api/version') {
      this.sendJson(res, 200, { version: this.version });
      return;
    }
    if (method === 'GET' && path === '/api/tags') {
      const names = this.mode === 'missing-model' ? [UNRELATED_MODEL] : this.installedModels;
      this.sendJson(res, 200, { models: names.map(modelEntry) });
      return;
    }
    if (method === 'POST' && path === '/api/chat') {
      void this.handleChat(req, res);
      return;
    }
    this.sendJson(res, 404, { error: `stub has no route for ${method} ${path}` });
  }

  private async handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const raw = await readBody(req);
    let body: unknown = raw;
    try {
      body = JSON.parse(raw);
    } catch {
      // 원문을 그대로 기록한다
    }
    this.chatBodies.push(body);
    const model = typeof body === 'object' && body !== null && 'model' in body && typeof body.model === 'string' ? body.model : 'unknown';

    const chat = this.chatOptions;
    const tokens = chat.tokens ?? ['Hello', ' world'];
    const delayMs = chat.lineDelayMs ?? 0;
    const tokenLine = (content: string): string =>
      JSON.stringify({
        model,
        created_at: '2026-01-01T00:00:00Z',
        message: { role: 'assistant', content },
        done: false,
      });
    const doneLine = JSON.stringify({
      model,
      created_at: '2026-01-01T00:00:00Z',
      message: { role: 'assistant', content: '' },
      done: true,
      done_reason: chat.doneReason ?? 'stop',
      total_duration: 3_000_000_000,
      load_duration: 1_000_000_000,
      prompt_eval_count: chat.promptEvalCount ?? 12,
      prompt_eval_cached_count: chat.promptEvalCachedCount ?? 0,
      prompt_eval_duration: 500_000_000,
      eval_count: chat.evalCount ?? tokens.length,
      eval_duration: 1_500_000_000,
    });

    switch (this.mode) {
      case 'chat-hang':
        // 헤더도 보내지 않는다. 소켓은 close()에서 정리한다.
        return;
      case 'chat-missing-model':
        this.sendJson(res, 404, { error: `model "${model}" not found, try pulling it first` });
        return;
      case 'chat-invalid-line':
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.end('this is not json\n');
        return;
      case 'chat-error-midstream':
        await this.writeLines(res, [...tokens.slice(0, 1).map(tokenLine), JSON.stringify({ error: 'stub stream failure' })], delayMs);
        res.end();
        return;
      case 'chat-no-done':
        await this.writeLines(res, tokens.map(tokenLine), delayMs);
        res.end();
        return;
      case 'chat-stall':
        await this.writeLines(res, tokens.map(tokenLine), delayMs);
        // 연결을 열어 둔 채 끝내지 않는다
        return;
      case 'chat-ok':
      case 'ok':
      case 'missing-model':
      case 'hang':
      case 'http-500':
      case 'invalid-json':
        await this.writeLines(res, [...tokens.map(tokenLine), doneLine], delayMs);
        res.end();
        return;
      default:
        assertNever(this.mode);
    }
  }

  // 줄마다 write하고 delayMs만큼 쉰다. 클라이언트가 끊으면 멈춘다
  private async writeLines(res: ServerResponse, lines: readonly string[], delayMs: number): Promise<void> {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.flushHeaders();
    for (const line of lines) {
      if (res.destroyed || res.writableEnded) {
        return;
      }
      res.write(`${line}\n`);
      if (delayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }
}
