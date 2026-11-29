import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

// Ollama HTTP API(/api/version, /api/tags)를 흉내 내는 테스트용 스텁. 통합 테스트는 실제 Ollama를 쓰지 않는다.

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
  | 'hang';

export interface OllamaStubRequestRecord {
  readonly method: string;
  readonly path: string;
}

export interface OllamaStubOptions {
  readonly mode?: OllamaStubMode;
  // ok 모드에서 /api/tags가 돌려줄 모델 태그 이름
  readonly installedModels?: readonly string[];
  readonly version?: string;
}

export const DEFAULT_STUB_INSTALLED_MODELS: readonly string[] = ['qwen3:8b', 'bge-m3:latest'];
const UNRELATED_MODEL = 'stub-unrelated:latest';
const DEFAULT_STUB_VERSION = '0.0.0-stub';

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

  private mode: OllamaStubMode;
  private installedModels: readonly string[];
  private readonly version: string;
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;

  private constructor(options: OllamaStubOptions) {
    this.mode = options.mode ?? 'ok';
    this.installedModels = options.installedModels ?? DEFAULT_STUB_INSTALLED_MODELS;
    this.version = options.version ?? DEFAULT_STUB_VERSION;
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
        this.handleRoute(method, path, res);
        return;
      default:
        this.sendJson(res, 500, { error: 'unknown stub mode' });
    }
  }

  private handleRoute(method: string, path: string, res: ServerResponse): void {
    if (method === 'GET' && path === '/api/version') {
      this.sendJson(res, 200, { version: this.version });
      return;
    }
    if (method === 'GET' && path === '/api/tags') {
      const names = this.mode === 'missing-model' ? [UNRELATED_MODEL] : this.installedModels;
      this.sendJson(res, 200, { models: names.map(modelEntry) });
      return;
    }
    this.sendJson(res, 404, { error: `stub has no route for ${method} ${path}` });
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }
}
