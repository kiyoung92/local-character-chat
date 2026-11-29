// vite.config.ts가 쓰는 순수 환경 변수 해석 헬퍼 (Node 전용 API 없음, 테스트에서 직접 import 가능)

export interface WebServerEnv {
  readonly devPort: number;
  readonly previewPort: number;
  readonly apiProxyTarget: string;
}

export type EnvSource = Readonly<Record<string, string | undefined>>;

const DEFAULT_WEB_DEV_PORT = 5173;
const DEFAULT_WEB_PREVIEW_PORT = 4173;
const DEFAULT_API_PORT = 3000;
const LOOPBACK_V4 = '127.0.0.1';

// api(packages/adapters/src/config/env.ts의 dropEmpty)와 같이 빈 값/공백뿐인 값은 미설정으로 취급하고,
// 앞뒤 공백은 제거한다
function readTrimmed(env: EnvSource, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

// 앞뒤 공백을 뺀 값이 10진 정수 1~65535일 때만 허용한다 ("3000abc", "0", "1.5" 등은 거부).
// 미설정·빈 값이면 기본값을 쓴다.
// 오류 메시지에는 변수 이름만 넣고, 값 자체나 다른 환경 변수는 출력하지 않는다.
export function parsePort(env: EnvSource, name: string, fallback: number): number {
  const raw = readTrimmed(env, name);
  if (raw === undefined) {
    return fallback;
  }
  if (!/^[1-9]\d{0,4}$/.test(raw)) {
    throw new Error(`${name} must be an integer port between 1 and 65535`);
  }
  const port = Number(raw);
  if (port > 65535) {
    throw new Error(`${name} must be an integer port between 1 and 65535`);
  }
  return port;
}

// API_HOST는 api의 "바인드" 주소이므로 프록시가 "접속"할 주소로 바꾼다.
// - localhost, 127.x.x.x: 그대로 사용
// - ::1: URL에서는 대괄호가 필요하므로 [::1]
// - 0.0.0.0, :: 같은 와일드카드나 그 밖의 주소: 루프백(127.0.0.1)으로 접속한다 (프록시는 항상 로컬 api만 대상으로 한다)
export function resolveProxyHost(apiHost: string | undefined): string {
  const trimmed = apiHost?.trim();
  if (trimmed === undefined || trimmed === '') {
    return LOOPBACK_V4;
  }
  const host = trimmed.toLowerCase();
  if (host === 'localhost' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
    return host;
  }
  if (host === '::1' || host === '[::1]') {
    return '[::1]';
  }
  return LOOPBACK_V4;
}

export function resolveWebServerEnv(env: EnvSource): WebServerEnv {
  const apiPort = parsePort(env, 'API_PORT', DEFAULT_API_PORT);
  return {
    devPort: parsePort(env, 'WEB_DEV_PORT', DEFAULT_WEB_DEV_PORT),
    previewPort: parsePort(env, 'WEB_PREVIEW_PORT', DEFAULT_WEB_PREVIEW_PORT),
    apiProxyTarget: `http://${resolveProxyHost(readTrimmed(env, 'API_HOST'))}:${String(apiPort)}`,
  };
}

// 루트 .env 로딩. api/worker(packages/adapters/src/config/load-env-file.ts)와 같은 규칙을 따른다.
// - 워크스페이스 루트의 .env 하나만 읽는다 (.env.local, .env.[mode], 변수 확장 없음)
// - 우선순위: process 환경 변수 > .env 파일. process.env는 변경하지 않는다
// Vite의 loadEnv/envDir는 쓰지 않는다: .env에 NODE_ENV가 있으면 process.env.VITE_USER_NODE_ENV가 설정되어
// `vite build`가 개발 빌드(isProduction=false)로 바뀌고, 읽는 파일 집합도 api와 달라진다.
// 이 모듈은 브라우저 lint 규칙(node:* 금지) 아래에 있으므로 파일 I/O는 vite.config.ts가 주입한다.
export interface EnvFileIo {
  // 파일이 없으면 undefined를 반환한다
  readonly readFile: (filePath: string) => string | undefined;
  // node:util의 parseEnv
  readonly parse: (content: string) => EnvSource;
}

// 오류 메시지에는 파일 이름과 오류 코드만 넣고 파일 내용/값은 넣지 않는다
export function loadWorkspaceEnv(envFilePath: string, processEnv: EnvSource, io: EnvFileIo): EnvSource {
  let fileEnv: EnvSource = {};
  try {
    const content = io.readFile(envFilePath);
    if (content !== undefined) {
      fileEnv = io.parse(content);
    }
  } catch (error: unknown) {
    const reason = error instanceof Error && 'code' in error ? String(error.code) : 'read failed';
    throw new Error(`cannot read .env (${reason})`, { cause: error });
  }
  return { ...fileEnv, ...processEnv };
}
