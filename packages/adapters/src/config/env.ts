import path from 'node:path';

import { err, ok, RERANKER_PROVIDERS } from '@lcc/shared';
import type { RerankerProvider, Result } from '@lcc/shared';
import { z } from 'zod';

import type { RawEnv } from './load-env-file.js';

// api/worker/CLI 공통 서버 환경 변수 스키마.
// 오류 메시지는 변수 이름과 문제만 담고, 값(비밀 포함 가능)은 절대 출력하지 않는다.

export const NODE_ENVS = ['development', 'test', 'production'] as const;
export type NodeEnv = (typeof NODE_ENVS)[number];

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const HOST_PATTERN = /^[A-Za-z0-9.:-]+$/;
const BROKER_PATTERN = /^[A-Za-z0-9.-]+:(\d{1,5})$/;

const brokerList = z.string().transform((value, ctx) => {
  const brokers = value
    .split(',')
    .map((broker) => broker.trim())
    .filter((broker) => broker.length > 0);
  if (brokers.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'must list at least one host:port broker' });
    return z.NEVER;
  }
  for (const broker of brokers) {
    const match = BROKER_PATTERN.exec(broker);
    const port = match?.[1] === undefined ? Number.NaN : Number(match[1]);
    if (!(port >= 1 && port <= 65_535)) {
      ctx.addIssue({ code: 'custom', message: 'each broker must be host:port with a port in 1-65535' });
      return z.NEVER;
    }
  }
  return brokers;
});

const portNumber = z.coerce
  .number({ error: 'must be an integer port' })
  .int({ error: 'must be an integer port' })
  .min(1, { error: 'must be in 1-65535' })
  .max(65_535, { error: 'must be in 1-65535' });

// 밀리초 정수 범위 변수 (오류 메시지에 값은 넣지 않는다)
function millisecondsInRange(min: number, max: number) {
  const range = `must be in ${String(min)}-${String(max)}`;
  return z.coerce
    .number({ error: 'must be an integer number of milliseconds' })
    .int({ error: 'must be an integer number of milliseconds' })
    .min(min, { error: range })
    .max(max, { error: range });
}

// 상대 경로는 워크스페이스 루트 기준
const filePath = z.string().min(1, { error: 'must not be empty' });

export const DEFAULT_TOKENIZER_CACHE_DIR = './.cache/tokenizers';

export const ServerEnvSchema = z.object({
  NODE_ENV: z.enum(NODE_ENVS, { error: `must be one of ${NODE_ENVS.join(', ')}` }).default('development'),
  LOG_LEVEL: z.enum(LOG_LEVELS, { error: `must be one of ${LOG_LEVELS.join(', ')}` }).default('info'),
  API_HOST: z.string().regex(HOST_PATTERN, { error: 'must be a hostname or IP address' }).default('127.0.0.1'),
  API_PORT: portNumber.default(3000),
  // Vite 개발 서버 포트. api Host 허용 목록에 들어간다. apps/web/vite.config.ts의 /api 프록시가
  // changeOrigin: false로 브라우저의 원래 Host(127.0.0.1:<포트>/localhost:<포트>)를 그대로 넘기는 것을 전제로 한다.
  // 따라서 vite.config는 changeOrigin을 false로 유지해야 하고 server.allowedHosts를 true로 설정하면 안 된다
  // (Vite가 임의 Host를 받아 api까지 넘기면 DNS rebinding 방어가 무력화된다).
  WEB_DEV_PORT: portNumber.default(5173),
  DATABASE_URL: z.url({
    protocol: /^postgres(ql)?$/,
    error: (issue) => (issue.input === undefined ? 'is required' : 'must be a postgres:// or postgresql:// URL'),
  }),
  KAFKA_BROKERS: brokerList.default(['127.0.0.1:19092']),
  KAFKA_CLIENT_ID: z.string().min(1, { error: 'must not be empty' }).default('lcc'),
  OLLAMA_BASE_URL: z
    .url({ protocol: /^https?$/, error: 'must be an http:// or https:// URL' })
    .default('http://127.0.0.1:11434'),
  RERANKER: z.enum(RERANKER_PROVIDERS, { error: `must be one of ${RERANKER_PROVIDERS.join(', ')}` }).default('noop'),
  BLOB_ROOT: filePath.default('./data'),
  MODELS_CONFIG_PATH: filePath.default('./config/models.yaml'),
  TOPICS_CONFIG_PATH: filePath.default('./config/topics.yaml'),
  // `make tokenizers`가 토크나이저 파일을 내려받는 디렉터리 (gitignore된 .cache/ 아래). 런타임에는 읽기만 한다.
  TOKENIZER_CACHE_DIR: filePath.default(DEFAULT_TOKENIZER_CACHE_DIR),
  HEALTH_TIMEOUT_MS: z.coerce
    .number({ error: 'must be an integer number of milliseconds' })
    .int({ error: 'must be an integer number of milliseconds' })
    .min(100, { error: 'must be in 100-10000' })
    .max(10_000, { error: 'must be in 100-10000' })
    .default(2000),
  // LLM 호출 시작부터 첫 토큰(또는 done)까지의 제한 시간 (모델 콜드 로드·Ollama 대기열 포함).
  // 두 생성 제한 시간의 최댓값은 300000이다: Node 내장 fetch(undici)의 기본 headersTimeout/bodyTimeout이
  // 300초라, 그보다 긴 값은 적용되지 못하고 undici가 먼저 연결을 끊어 ollama_unavailable로 잘못 보고된다.
  GENERATION_START_TIMEOUT_MS: millisecondsInRange(1000, 300_000).default(120_000),
  // 첫 토큰 이후 청크 사이의 최대 간격 (최댓값은 위와 같은 이유로 300000)
  GENERATION_IDLE_TIMEOUT_MS: millisecondsInRange(1000, 300_000).default(60_000),
  // SSE 하트비트 주석(`: ping`) 간격
  SSE_HEARTBEAT_INTERVAL_MS: millisecondsInRange(1000, 60_000).default(15_000),
});

export interface ServerEnv {
  readonly nodeEnv: NodeEnv;
  readonly logLevel: LogLevel;
  readonly apiHost: string;
  readonly apiPort: number;
  readonly webDevPort: number;
  // api가 받아들이는 Host 헤더 값 (소문자 host:port, 포트 80이면 포트 없는 형태도 포함).
  // DNS rebinding 방어용이며 API_PORT/WEB_DEV_PORT와 루프백 API_HOST에서 파생한다.
  readonly allowedHosts: readonly string[];
  readonly databaseUrl: string;
  readonly kafkaBrokers: readonly string[];
  readonly kafkaClientId: string;
  // 끝의 '/'를 제거한 기본 URL
  readonly ollamaBaseUrl: string;
  readonly reranker: RerankerProvider;
  readonly workspaceRoot: string;
  // 아래 경로는 모두 절대 경로로 해석된 값이다
  readonly blobRoot: string;
  readonly modelsConfigPath: string;
  readonly topicsConfigPath: string;
  readonly tokenizerCacheDir: string;
  readonly healthTimeoutMs: number;
  readonly generationStartTimeoutMs: number;
  readonly generationIdleTimeoutMs: number;
  readonly sseHeartbeatIntervalMs: number;
}

// 루프백 호스트 이름만 허용한다 (LAN IP/임의 도메인으로 들어온 요청은 거부)
export const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost'] as const;

// Host 헤더 형태로 바꾼다 (IPv6 리터럴은 대괄호로 감싼다)
function hostHeaderName(hostname: string): string {
  const normalized = hostname.toLowerCase();
  return normalized.includes(':') ? `[${normalized}]` : normalized;
}

// 기본 루프백 이름 × 포트 조합에, extraApiHosts(포트와 짝지은 추가 이름)를 더한다.
// 브라우저는 기본 포트 80이면 Host에서 포트를 생략하므로 포트 80에는 포트 없는 형태도 넣는다.
export function buildAllowedHosts(
  ports: readonly number[],
  extraHosts: readonly { readonly hostname: string; readonly port: number }[] = [],
): readonly string[] {
  const hosts = new Set<string>();
  const add = (hostname: string, port: number): void => {
    const name = hostHeaderName(hostname);
    hosts.add(`${name}:${String(port)}`);
    if (port === 80) {
      hosts.add(name);
    }
  };
  for (const port of ports) {
    for (const hostname of LOOPBACK_HOSTNAMES) {
      add(hostname, port);
    }
  }
  for (const extra of extraHosts) {
    add(extra.hostname, extra.port);
  }
  return [...hosts];
}

// API_HOST가 루프백 주소인지 (아니면 api가 경고 로그를 남긴다)
export function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase();
  return normalized === 'localhost' || normalized === '::1' || /^127(\.\d{1,3}){3}$/.test(normalized);
}

export interface EnvIssue {
  readonly variable: string;
  readonly message: string;
}

export interface EnvError {
  readonly kind: 'invalid_env';
  // 사람이 읽는 요약 (변수 이름과 문제만 포함)
  readonly message: string;
  readonly issues: readonly EnvIssue[];
}

// 빈 문자열(`API_PORT=`)은 미설정으로 취급해 기본값이 적용되게 한다
function dropEmpty(raw: RawEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined && value.trim() !== '') {
      result[key] = value;
    }
  }
  return result;
}

export function formatEnvIssues(issues: readonly EnvIssue[]): string {
  return `invalid environment: ${issues.map((issue) => `${issue.variable} ${issue.message}`).join('; ')}`;
}

function envError(error: z.ZodError): EnvError {
  const issues = error.issues.map((issue) => {
    const variable = issue.path.map(String).join('.');
    return { variable: variable === '' ? '(root)' : variable, message: issue.message };
  });
  return { kind: 'invalid_env', message: formatEnvIssues(issues), issues };
}

export function parseServerEnv(raw: RawEnv, workspaceRoot: string): Result<ServerEnv, EnvError> {
  const parsed = ServerEnvSchema.safeParse(dropEmpty(raw));
  if (!parsed.success) {
    return err(envError(parsed.error));
  }
  const env = parsed.data;
  const resolve = (value: string): string => path.resolve(workspaceRoot, value);
  return ok({
    nodeEnv: env.NODE_ENV,
    logLevel: env.LOG_LEVEL,
    apiHost: env.API_HOST,
    apiPort: env.API_PORT,
    webDevPort: env.WEB_DEV_PORT,
    // API_HOST가 기본 이름 외의 루프백 주소(::1, 127.0.0.2 등)면 그 주소로 직접 접근하는 요청도 허용한다.
    // 루프백이 아닌 API_HOST(0.0.0.0, LAN IP)는 넣지 않는다 (api가 경고 로그를 남기고 그 Host는 421).
    allowedHosts: buildAllowedHosts(
      [env.API_PORT, env.WEB_DEV_PORT],
      isLoopbackHost(env.API_HOST) ? [{ hostname: env.API_HOST, port: env.API_PORT }] : [],
    ),
    databaseUrl: env.DATABASE_URL,
    kafkaBrokers: env.KAFKA_BROKERS,
    kafkaClientId: env.KAFKA_CLIENT_ID,
    ollamaBaseUrl: env.OLLAMA_BASE_URL.replace(/\/+$/, ''),
    reranker: env.RERANKER,
    workspaceRoot,
    blobRoot: resolve(env.BLOB_ROOT),
    modelsConfigPath: resolve(env.MODELS_CONFIG_PATH),
    topicsConfigPath: resolve(env.TOPICS_CONFIG_PATH),
    tokenizerCacheDir: resolve(env.TOKENIZER_CACHE_DIR),
    healthTimeoutMs: env.HEALTH_TIMEOUT_MS,
    generationStartTimeoutMs: env.GENERATION_START_TIMEOUT_MS,
    generationIdleTimeoutMs: env.GENERATION_IDLE_TIMEOUT_MS,
    sseHeartbeatIntervalMs: env.SSE_HEARTBEAT_INTERVAL_MS,
  });
}

// `make tokenizers` CLI 전용 환경 변수. DATABASE_URL 등 서버 설정 없이도 실행할 수 있게 따로 검증한다.
// HF_TOKEN은 접근 승인이 필요한(gated) 토크나이저를 받을 때만 쓰며 ServerEnv에는 넣지 않는다 (로그/오류에 값을 남기지 않는다).
export const TokenizerEnvSchema = z.object({
  MODELS_CONFIG_PATH: filePath.default('./config/models.yaml'),
  TOKENIZER_CACHE_DIR: filePath.default(DEFAULT_TOKENIZER_CACHE_DIR),
  HF_TOKEN: z.string({ error: 'must be a string' }).optional(),
});

export interface TokenizerEnv {
  readonly workspaceRoot: string;
  // 절대 경로
  readonly modelsConfigPath: string;
  readonly tokenizerCacheDir: string;
  // 앞뒤 공백을 제거한 값. 비어 있으면 undefined
  readonly hfToken: string | undefined;
}

export function parseTokenizerEnv(raw: RawEnv, workspaceRoot: string): Result<TokenizerEnv, EnvError> {
  const parsed = TokenizerEnvSchema.safeParse(dropEmpty(raw));
  if (!parsed.success) {
    return err(envError(parsed.error));
  }
  const env = parsed.data;
  const token = env.HF_TOKEN?.trim();
  return ok({
    workspaceRoot,
    modelsConfigPath: path.resolve(workspaceRoot, env.MODELS_CONFIG_PATH),
    tokenizerCacheDir: path.resolve(workspaceRoot, env.TOKENIZER_CACHE_DIR),
    hfToken: token === undefined || token === '' ? undefined : token,
  });
}
