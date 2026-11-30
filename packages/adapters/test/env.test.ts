import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildAllowedHosts, DEFAULT_TOKENIZER_CACHE_DIR, formatEnvIssues, isLoopbackHost, parseServerEnv, parseTokenizerEnv } from '../src/index.js';
import type { EnvError, RawEnv, ServerEnv } from '../src/index.js';

const ROOT = '/work/space';
const VALID: RawEnv = { DATABASE_URL: 'postgres://example_user:example_password@127.0.0.1:15432/lcc' };

function parseOk(raw: RawEnv): ServerEnv {
  const result = parseServerEnv(raw, ROOT);
  if (!result.ok) {
    throw new Error(`expected valid env: ${result.error.message}`);
  }
  return result.value;
}

function parseErr(raw: RawEnv): EnvError {
  const result = parseServerEnv(raw, ROOT);
  if (result.ok) {
    throw new Error('expected invalid env');
  }
  return result.error;
}

function variablesOf(error: EnvError): string[] {
  return error.issues.map((issue) => issue.variable);
}

describe('parseServerEnv: 기본값', () => {
  it('DATABASE_URL만 있으면 나머지는 설계의 기본값을 쓴다', () => {
    expect(parseOk(VALID)).toEqual({
      nodeEnv: 'development',
      logLevel: 'info',
      apiHost: '127.0.0.1',
      apiPort: 3000,
      webDevPort: 5173,
      allowedHosts: ['127.0.0.1:3000', 'localhost:3000', '127.0.0.1:5173', 'localhost:5173'],
      databaseUrl: 'postgres://example_user:example_password@127.0.0.1:15432/lcc',
      kafkaBrokers: ['127.0.0.1:19092'],
      kafkaClientId: 'lcc',
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      reranker: 'noop',
      workspaceRoot: ROOT,
      blobRoot: path.resolve(ROOT, './data'),
      modelsConfigPath: path.resolve(ROOT, './config/models.yaml'),
      topicsConfigPath: path.resolve(ROOT, './config/topics.yaml'),
      tokenizerCacheDir: path.resolve(ROOT, './.cache/tokenizers'),
      healthTimeoutMs: 2000,
      generationStartTimeoutMs: 120_000,
      generationIdleTimeoutMs: 60_000,
      sseHeartbeatIntervalMs: 15_000,
    });
  });

  it('빈 문자열 값은 미설정으로 보고 기본값을 적용한다', () => {
    const env = parseOk({ ...VALID, API_PORT: '', LOG_LEVEL: '  ', KAFKA_BROKERS: '', WEB_DEV_PORT: '' });
    expect(env.apiPort).toBe(3000);
    expect(env.webDevPort).toBe(5173);
    expect(env.logLevel).toBe('info');
    expect(env.kafkaBrokers).toEqual(['127.0.0.1:19092']);
  });
});

describe('parseServerEnv: 값 해석', () => {
  it('문자열 숫자를 정수로 변환하고 경로를 루트 기준 절대 경로로 해석한다', () => {
    const env = parseOk({
      ...VALID,
      API_PORT: '8080',
      HEALTH_TIMEOUT_MS: '500',
      BLOB_ROOT: 'var/blobs',
      MODELS_CONFIG_PATH: '/etc/lcc/models.yaml',
      TOPICS_CONFIG_PATH: '../topics.yaml',
    });
    expect(env.apiPort).toBe(8080);
    expect(env.healthTimeoutMs).toBe(500);
    expect(env.blobRoot).toBe('/work/space/var/blobs');
    expect(env.modelsConfigPath).toBe('/etc/lcc/models.yaml');
    expect(env.topicsConfigPath).toBe('/work/topics.yaml');
  });

  it('KAFKA_BROKERS는 쉼표로 나누고 공백을 정리한다', () => {
    expect(parseOk({ ...VALID, KAFKA_BROKERS: ' 192.0.2.1:9092 , broker-2.example:9093,' }).kafkaBrokers).toEqual([
      '192.0.2.1:9092',
      'broker-2.example:9093',
    ]);
  });

  it('OLLAMA_BASE_URL 끝의 슬래시를 제거한다', () => {
    expect(parseOk({ ...VALID, OLLAMA_BASE_URL: 'http://localhost:11434///' }).ollamaBaseUrl).toBe('http://localhost:11434');
  });

  it('postgresql:// 스킴도 허용한다', () => {
    expect(parseOk({ DATABASE_URL: 'postgresql://example_user:example_password@db.example:5432/example_db' }).databaseUrl).toBe('postgresql://example_user:example_password@db.example:5432/example_db');
  });

  it('열거형 값(NODE_ENV, LOG_LEVEL, RERANKER)을 받아들인다', () => {
    const env = parseOk({ ...VALID, NODE_ENV: 'production', LOG_LEVEL: 'silent', RERANKER: 'onnx' });
    expect(env.nodeEnv).toBe('production');
    expect(env.logLevel).toBe('silent');
    expect(env.reranker).toBe('onnx');
  });

  it('포트와 헬스 타임아웃의 경계값을 허용한다', () => {
    expect(parseOk({ ...VALID, API_PORT: '1' }).apiPort).toBe(1);
    expect(parseOk({ ...VALID, API_PORT: '65535' }).apiPort).toBe(65_535);
    expect(parseOk({ ...VALID, WEB_DEV_PORT: '1' }).webDevPort).toBe(1);
    expect(parseOk({ ...VALID, WEB_DEV_PORT: '65535' }).webDevPort).toBe(65_535);
    expect(parseOk({ ...VALID, HEALTH_TIMEOUT_MS: '100' }).healthTimeoutMs).toBe(100);
    expect(parseOk({ ...VALID, HEALTH_TIMEOUT_MS: '10000' }).healthTimeoutMs).toBe(10_000);
  });
});

describe('parseServerEnv: 채팅 생성 타임아웃과 하트비트 (I6, AC13/AC14)', () => {
  const RANGES: readonly (readonly [string, 'generationStartTimeoutMs' | 'generationIdleTimeoutMs' | 'sseHeartbeatIntervalMs', number, number, number])[] = [
    ['GENERATION_START_TIMEOUT_MS', 'generationStartTimeoutMs', 120_000, 1000, 300_000],
    ['GENERATION_IDLE_TIMEOUT_MS', 'generationIdleTimeoutMs', 60_000, 1000, 300_000],
    ['SSE_HEARTBEAT_INTERVAL_MS', 'sseHeartbeatIntervalMs', 15_000, 1000, 60_000],
  ];

  for (const [variable, field, defaultValue, min, max] of RANGES) {
    it(`${variable}: 기본값 ${String(defaultValue)}, 경계 ${String(min)}~${String(max)}를 허용한다`, () => {
      expect(parseOk(VALID)[field]).toBe(defaultValue);
      expect(parseOk({ ...VALID, [variable]: '' })[field]).toBe(defaultValue);
      expect(parseOk({ ...VALID, [variable]: String(min) })[field]).toBe(min);
      expect(parseOk({ ...VALID, [variable]: String(max) })[field]).toBe(max);
    });

    it(`${variable}: 범위 밖·소수·숫자가 아닌 값은 변수 이름만 보고하고 값은 출력하지 않는다`, () => {
      for (const bad of [String(min - 1), String(max + 1), '1500.5', 'fast', '-1']) {
        expect(variablesOf(parseErr({ ...VALID, [variable]: bad })), bad).toEqual([variable]);
      }
      const secret = 'example-secret-value-xyz';
      expect(JSON.stringify(parseErr({ ...VALID, [variable]: secret }))).not.toContain(secret);
    });
  }
});

describe('parseServerEnv: 잘못된 값', () => {
  const INVALID_CASES: readonly (readonly [string, RawEnv])[] = [
    ['API_PORT', { ...VALID, API_PORT: 'abc' }],
    ['API_PORT', { ...VALID, API_PORT: '0' }],
    ['API_PORT', { ...VALID, API_PORT: '65536' }],
    ['API_PORT', { ...VALID, API_PORT: '30.5' }],
    ['WEB_DEV_PORT', { ...VALID, WEB_DEV_PORT: '0' }],
    ['WEB_DEV_PORT', { ...VALID, WEB_DEV_PORT: '65536' }],
    ['WEB_DEV_PORT', { ...VALID, WEB_DEV_PORT: '-1' }],
    ['WEB_DEV_PORT', { ...VALID, WEB_DEV_PORT: '51.73' }],
    ['WEB_DEV_PORT', { ...VALID, WEB_DEV_PORT: 'vite' }],
    ['API_HOST', { ...VALID, API_HOST: 'bad host!' }],
    ['DATABASE_URL', { DATABASE_URL: 'foo' }],
    ['DATABASE_URL', { DATABASE_URL: 'mysql://example_user:example_password@db.example/example_db' }],
    ['DATABASE_URL', {}],
    ['NODE_ENV', { ...VALID, NODE_ENV: 'staging' }],
    ['LOG_LEVEL', { ...VALID, LOG_LEVEL: 'verbose' }],
    ['KAFKA_BROKERS', { ...VALID, KAFKA_BROKERS: 'no-port' }],
    ['KAFKA_BROKERS', { ...VALID, KAFKA_BROKERS: 'host:0' }],
    ['KAFKA_BROKERS', { ...VALID, KAFKA_BROKERS: 'host:70000' }],
    ['KAFKA_BROKERS', { ...VALID, KAFKA_BROKERS: ' , ' }],
    ['OLLAMA_BASE_URL', { ...VALID, OLLAMA_BASE_URL: 'ftp://host' }],
    ['OLLAMA_BASE_URL', { ...VALID, OLLAMA_BASE_URL: 'not a url' }],
    ['RERANKER', { ...VALID, RERANKER: 'cohere' }],
    ['HEALTH_TIMEOUT_MS', { ...VALID, HEALTH_TIMEOUT_MS: '99' }],
    ['HEALTH_TIMEOUT_MS', { ...VALID, HEALTH_TIMEOUT_MS: '10001' }],
    ['HEALTH_TIMEOUT_MS', { ...VALID, HEALTH_TIMEOUT_MS: 'fast' }],
  ];

  for (const [variable, raw] of INVALID_CASES) {
    it(`${variable}: ${JSON.stringify(raw[variable] ?? '(missing)')}를 거부하고 변수 이름을 보고한다`, () => {
      const error = parseErr(raw);
      expect(error.kind).toBe('invalid_env');
      expect(variablesOf(error)).toContain(variable);
      expect(error.message.startsWith('invalid environment:')).toBe(true);
      expect(error.message).toContain(variable);
    });
  }

  it('DATABASE_URL이 없으면 "is required"로 안내한다', () => {
    expect(parseErr({}).issues).toEqual([{ variable: 'DATABASE_URL', message: 'is required' }]);
  });

  it('여러 변수가 동시에 틀리면 모두 보고한다', () => {
    const error = parseErr({ DATABASE_URL: 'foo', API_PORT: 'abc', LOG_LEVEL: 'loud' });
    expect(variablesOf(error).sort()).toEqual(['API_PORT', 'DATABASE_URL', 'LOG_LEVEL']);
  });
});

describe('parseServerEnv: 값을 절대 출력하지 않는다 (AC13)', () => {
  // 비밀로 취급할 마커. 오류 출력의 어느 곳에도 나타나면 안 된다.
  const SECRET = 'example-secret-value-xyz';

  const LEAK_CASES: readonly (readonly [string, RawEnv])[] = [
    ['잘못된 스킴의 DATABASE_URL', { DATABASE_URL: `mysql://example_user:${SECRET}@db.example:3306/app` }],
    ['URL이 아닌 DATABASE_URL', { DATABASE_URL: SECRET }],
    ['잘못된 API_PORT', { ...VALID, API_PORT: SECRET }],
    ['잘못된 WEB_DEV_PORT', { ...VALID, WEB_DEV_PORT: SECRET }],
    ['잘못된 LOG_LEVEL', { ...VALID, LOG_LEVEL: SECRET }],
    ['잘못된 NODE_ENV', { ...VALID, NODE_ENV: SECRET }],
    ['잘못된 KAFKA_BROKERS', { ...VALID, KAFKA_BROKERS: `${SECRET}-no-port` }],
    ['잘못된 OLLAMA_BASE_URL', { ...VALID, OLLAMA_BASE_URL: `ftp://example_user:${SECRET}@host.example` }],
    ['잘못된 RERANKER', { ...VALID, RERANKER: SECRET }],
    ['잘못된 HEALTH_TIMEOUT_MS', { ...VALID, HEALTH_TIMEOUT_MS: SECRET }],
    ['잘못된 API_HOST', { ...VALID, API_HOST: `${SECRET} !` }],
  ];

  for (const [name, raw] of LEAK_CASES) {
    it(`${name}: 오류의 어디에도 입력 값이 없다`, () => {
      const error = parseErr(raw);
      expect(error.message).not.toContain(SECRET);
      expect(JSON.stringify(error)).not.toContain(SECRET);
      expect(formatEnvIssues(error.issues)).not.toContain(SECRET);
    });
  }

  it('올바른 DATABASE_URL의 비밀번호도 다른 변수 오류에 섞이지 않는다', () => {
    const error = parseErr({ DATABASE_URL: `postgres://example_user:${SECRET}@127.0.0.1:15432/lcc`, API_PORT: 'abc' });
    expect(JSON.stringify(error)).not.toContain(SECRET);
    expect(variablesOf(error)).toEqual(['API_PORT']);
  });
});

describe('parseServerEnv: Host 허용 목록 (DNS rebinding 방어)', () => {
  it('API_PORT와 WEB_DEV_PORT에서 루프백 host:port 목록을 파생한다', () => {
    const env = parseOk({ ...VALID, API_PORT: '8080', WEB_DEV_PORT: '4000' });
    expect(env.apiPort).toBe(8080);
    expect(env.webDevPort).toBe(4000);
    expect(env.allowedHosts).toEqual(['127.0.0.1:8080', 'localhost:8080', '127.0.0.1:4000', 'localhost:4000']);
  });

  it('두 포트가 같으면 중복 없이 한 번만 담는다', () => {
    expect(parseOk({ ...VALID, API_PORT: '5173' }).allowedHosts).toEqual(['127.0.0.1:5173', 'localhost:5173']);
  });

  it('API_HOST가 루프백이 아니어도 허용 목록은 루프백 이름만 담는다', () => {
    const env = parseOk({ ...VALID, API_HOST: '0.0.0.0' });
    expect(env.allowedHosts).toEqual(['127.0.0.1:3000', 'localhost:3000', '127.0.0.1:5173', 'localhost:5173']);
    expect(env.allowedHosts.some((host) => host.startsWith('0.0.0.0'))).toBe(false);
  });

  it('API_HOST=::1이면 대괄호로 감싼 [::1]:<API_PORT>가 맨 뒤에 추가된다', () => {
    expect(parseOk({ ...VALID, API_HOST: '::1' }).allowedHosts).toEqual([
      '127.0.0.1:3000',
      'localhost:3000',
      '127.0.0.1:5173',
      'localhost:5173',
      '[::1]:3000',
    ]);
  });

  it('API_HOST=127.0.0.2처럼 다른 루프백 IPv4면 <주소>:<API_PORT>가 맨 뒤에 추가된다', () => {
    const hosts = parseOk({ ...VALID, API_HOST: '127.0.0.2' }).allowedHosts;
    expect(hosts.at(-1)).toBe('127.0.0.2:3000');
    expect(hosts).toEqual(['127.0.0.1:3000', 'localhost:3000', '127.0.0.1:5173', 'localhost:5173', '127.0.0.2:3000']);
  });

  it('추가되는 API_HOST는 API_PORT와만 짝지어진다 (WEB_DEV_PORT와는 짝짓지 않는다)', () => {
    const hosts = parseOk({ ...VALID, API_HOST: '127.0.0.2', API_PORT: '8080', WEB_DEV_PORT: '4000' }).allowedHosts;
    expect(hosts).toContain('127.0.0.2:8080');
    expect(hosts).not.toContain('127.0.0.2:4000');
  });

  it.each(['localhost', 'LOCALHOST', 'LocalHost', '127.0.0.1'])('API_HOST=%s는 기본 항목과 겹치므로 중복 없이 기본 목록 그대로다', (apiHost) => {
    expect(parseOk({ ...VALID, API_HOST: apiHost }).allowedHosts).toEqual([
      '127.0.0.1:3000',
      'localhost:3000',
      '127.0.0.1:5173',
      'localhost:5173',
    ]);
  });

  it('API_HOST=::1의 항목은 소문자이고 허용 목록에 대문자가 없다', () => {
    const hosts = parseOk({ ...VALID, API_HOST: '::1' }).allowedHosts;
    expect(hosts.every((host) => host === host.toLowerCase())).toBe(true);
  });

  it.each(['0.0.0.0', '192.0.2.10', '198.51.100.1', '::'])('루프백이 아닌 API_HOST=%s는 허용 목록에 추가되지 않는다', (apiHost) => {
    const hosts = parseOk({ ...VALID, API_HOST: apiHost }).allowedHosts;
    expect(hosts).toEqual(['127.0.0.1:3000', 'localhost:3000', '127.0.0.1:5173', 'localhost:5173']);
    expect(hosts.some((host) => host.includes(apiHost))).toBe(false);
  });

  it('API_PORT=80이면 포트 없는 형태(브라우저가 Host에서 포트를 생략)도 api 항목에 포함된다', () => {
    expect(parseOk({ ...VALID, API_PORT: '80' }).allowedHosts).toEqual([
      '127.0.0.1:80',
      '127.0.0.1',
      'localhost:80',
      'localhost',
      '127.0.0.1:5173',
      'localhost:5173',
    ]);
  });

  it('WEB_DEV_PORT=80이어도 포트 없는 형태가 포함된다', () => {
    const hosts = parseOk({ ...VALID, WEB_DEV_PORT: '80' }).allowedHosts;
    expect(hosts).toEqual(['127.0.0.1:3000', 'localhost:3000', '127.0.0.1:80', '127.0.0.1', 'localhost:80', 'localhost']);
  });

  it('API_PORT=80과 API_HOST=::1이면 [::1]:80과 [::1]도 포함된다', () => {
    const hosts = parseOk({ ...VALID, API_PORT: '80', API_HOST: '::1' }).allowedHosts;
    expect(hosts).toContain('[::1]:80');
    expect(hosts).toContain('[::1]');
  });

  it('API_PORT가 80이 아니면 포트 없는 형태는 들어가지 않는다', () => {
    const hosts = parseOk({ ...VALID, API_HOST: '::1' }).allowedHosts;
    expect(hosts).not.toContain('127.0.0.1');
    expect(hosts).not.toContain('localhost');
    expect(hosts).not.toContain('[::1]');
  });

  it('WEB_DEV_PORT만 바꿔도 api 포트 항목은 기본값을 유지한다', () => {
    expect(parseOk({ ...VALID, WEB_DEV_PORT: '5199' }).allowedHosts).toEqual([
      '127.0.0.1:3000',
      'localhost:3000',
      '127.0.0.1:5199',
      'localhost:5199',
    ]);
  });
});

describe('buildAllowedHosts', () => {
  it('포트마다 127.0.0.1과 localhost를 만들고 중복을 제거한다', () => {
    expect(buildAllowedHosts([3000, 3000, 8000])).toEqual([
      '127.0.0.1:3000',
      'localhost:3000',
      '127.0.0.1:8000',
      'localhost:8000',
    ]);
  });

  it('포트가 없으면 빈 목록이다', () => {
    expect(buildAllowedHosts([])).toEqual([]);
  });

  it('포트 80이면 host:80과 포트 없는 host를 모두 만든다', () => {
    expect(buildAllowedHosts([80])).toEqual(['127.0.0.1:80', '127.0.0.1', 'localhost:80', 'localhost']);
  });

  it('추가 호스트는 기본 목록 뒤에 붙고 IPv6 리터럴은 대괄호로 감싼다', () => {
    expect(buildAllowedHosts([3000], [{ hostname: '::1', port: 3000 }])).toEqual([
      '127.0.0.1:3000',
      'localhost:3000',
      '[::1]:3000',
    ]);
  });

  it('buildAllowedHosts([80], [{::1, 80}])는 [::1]:80과 [::1]를 포함한다', () => {
    const hosts = buildAllowedHosts([80], [{ hostname: '::1', port: 80 }]);
    expect(hosts).toContain('[::1]:80');
    expect(hosts).toContain('[::1]');
  });

  it('추가 호스트의 대문자는 소문자로 바꾸고 기본 항목과 겹치면 중복을 제거한다', () => {
    expect(buildAllowedHosts([3000], [{ hostname: 'LOCALHOST', port: 3000 }])).toEqual(['127.0.0.1:3000', 'localhost:3000']);
    expect(buildAllowedHosts([3000], [{ hostname: 'FE80::1', port: 3000 }])).toContain('[fe80::1]:3000');
  });

  it('추가 호스트 인자를 생략하면 기본 목록만 만든다', () => {
    expect(buildAllowedHosts([3000], [])).toEqual(buildAllowedHosts([3000]));
  });
});

describe('isLoopbackHost', () => {
  it.each(['127.0.0.1', '127.1.2.3', 'localhost', 'LOCALHOST', 'LocalHost', '::1'])('%s는 루프백이다', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(['0.0.0.0', '192.0.2.10', '198.51.100.1', 'example.com', '::', '128.0.0.1', '127.0.0', '127.0.0.1.evil.example', '', 'localhost.evil.example'])(
    '%j는 루프백이 아니다',
    (host) => {
      expect(isLoopbackHost(host)).toBe(false);
    },
  );
});

describe('formatEnvIssues', () => {
  it('변수 이름과 문제를 세미콜론으로 이어 붙인다', () => {
    expect(
      formatEnvIssues([
        { variable: 'API_PORT', message: 'must be in 1-65535' },
        { variable: 'DATABASE_URL', message: 'is required' },
      ]),
    ).toBe('invalid environment: API_PORT must be in 1-65535; DATABASE_URL is required');
  });
});

describe('TOKENIZER_CACHE_DIR (T7)', () => {
  it('기본값은 ./.cache/tokenizers이고 워크스페이스 루트 기준 절대 경로로 해석한다', () => {
    expect(DEFAULT_TOKENIZER_CACHE_DIR).toBe('./.cache/tokenizers');
    expect(parseOk(VALID).tokenizerCacheDir).toBe(path.resolve(ROOT, '.cache', 'tokenizers'));
  });

  it('빈 문자열과 공백은 미설정으로 보고 기본값을 쓴다', () => {
    expect(parseOk({ ...VALID, TOKENIZER_CACHE_DIR: '' }).tokenizerCacheDir).toBe('/work/space/.cache/tokenizers');
    expect(parseOk({ ...VALID, TOKENIZER_CACHE_DIR: '   ' }).tokenizerCacheDir).toBe('/work/space/.cache/tokenizers');
  });

  it('상대 경로는 루트 기준으로, 절대 경로는 그대로 해석한다', () => {
    expect(parseOk({ ...VALID, TOKENIZER_CACHE_DIR: 'var/tokenizers' }).tokenizerCacheDir).toBe('/work/space/var/tokenizers');
    expect(parseOk({ ...VALID, TOKENIZER_CACHE_DIR: '../shared-cache' }).tokenizerCacheDir).toBe('/work/shared-cache');
    expect(parseOk({ ...VALID, TOKENIZER_CACHE_DIR: '/example/tokenizers' }).tokenizerCacheDir).toBe('/example/tokenizers');
  });

  it('HF_TOKEN은 ServerEnv에 들어가지 않는다 (서버 설정/로그로 새지 않음)', () => {
    const env = parseOk({ ...VALID, HF_TOKEN: 'example-hf-token' });

    expect(JSON.stringify(env)).not.toContain('example-hf-token');
    expect(Object.keys(env)).not.toContain('hfToken');
  });
});

describe('parseTokenizerEnv (make tokenizers CLI 전용)', () => {
  it('DATABASE_URL 없이도 기본값으로 해석한다', () => {
    const result = parseTokenizerEnv({}, ROOT);

    expect(result).toEqual({
      ok: true,
      value: {
        workspaceRoot: ROOT,
        modelsConfigPath: path.resolve(ROOT, 'config', 'models.yaml'),
        tokenizerCacheDir: path.resolve(ROOT, '.cache', 'tokenizers'),
        hfToken: undefined,
      },
    });
  });

  it('TOKENIZER_CACHE_DIR, MODELS_CONFIG_PATH를 재정의하고 HF_TOKEN은 앞뒤 공백을 제거한다', () => {
    const result = parseTokenizerEnv(
      { TOKENIZER_CACHE_DIR: 'custom/cache', MODELS_CONFIG_PATH: '/example/models.yaml', HF_TOKEN: '  example-hf-token \n' },
      ROOT,
    );

    expect(result).toMatchObject({
      ok: true,
      value: { tokenizerCacheDir: '/work/space/custom/cache', modelsConfigPath: '/example/models.yaml', hfToken: 'example-hf-token' },
    });
  });

  it('빈 HF_TOKEN은 없는 것으로 본다', () => {
    expect(parseTokenizerEnv({ HF_TOKEN: '' }, ROOT)).toMatchObject({ ok: true, value: { hfToken: undefined } });
    expect(parseTokenizerEnv({ HF_TOKEN: '   ' }, ROOT)).toMatchObject({ ok: true, value: { hfToken: undefined } });
  });
});
