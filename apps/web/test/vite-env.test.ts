import { describe, expect, it } from 'vitest';

import { loadWorkspaceEnv, parsePort, resolveProxyHost, resolveWebServerEnv } from '../vite.env.ts';
import type { EnvFileIo } from '../vite.env.ts';

const PORT_ERROR = (name: string): string => `${name} must be an integer port between 1 and 65535`;

describe('parsePort', () => {
  it('미설정(undefined)이면 fallback을 돌려준다', () => {
    expect(parsePort({}, 'WEB_DEV_PORT', 5173)).toBe(5173);
    expect(parsePort({ WEB_DEV_PORT: undefined }, 'WEB_DEV_PORT', 5173)).toBe(5173);
  });

  // api의 dropEmpty와 같은 의미론: 빈 값/공백뿐인 값은 미설정으로 보고 기본값을 쓴다
  it.each([['빈 문자열', ''], ['공백', ' '], ['탭/줄바꿈', '\t\n ']])('%s은 미설정으로 취급해 fallback을 돌려준다', (_label, raw) => {
    expect(parsePort({ P: raw }, 'P', 1234)).toBe(1234);
  });

  it.each([
    [' 5200 ', 5200],
    ['\t3000', 3000],
    ['3000\n', 3000],
  ])('앞뒤 공백은 제거하고 해석한다 (%j -> %i)', (raw, expected) => {
    expect(parsePort({ P: raw }, 'P', 1234)).toBe(expected);
  });

  it.each([
    ['1', 1],
    ['80', 80],
    ['3000', 3000],
    ['5173', 5173],
    ['65535', 65535],
  ])('유효한 포트 %s는 숫자 %i로 해석한다', (raw, expected) => {
    expect(parsePort({ P: raw }, 'P', 1234)).toBe(expected);
  });

  it('다른 이름의 변수는 읽지 않는다', () => {
    expect(parsePort({ OTHER: '9999' }, 'P', 1234)).toBe(1234);
  });

  it.each([
    ['0', '0'],
    ['선행 0', '01'],
    ['음수', '-1'],
    ['소수', '1.5'],
    ['뒤에 문자', '3000abc'],
    ['앞에 문자', 'abc3000'],
    ['내부 공백', '30 00'],
    ['16진수', '0x1F90'],
    ['지수 표기', '1e3'],
    ['65536 초과', '65536'],
    ['매우 큰 수', '99999'],
    ['6자리', '100000'],
    ['부호', '+3000'],
    ['내부 줄바꿈', '30\n00'],
    ['공백을 제거해도 범위 초과', ' 65536 '],
  ])('잘못된 포트(%s)는 변수 이름만 담은 오류를 던진다', (_label, raw) => {
    expect(() => parsePort({ P: raw }, 'P', 1234)).toThrow(new Error(PORT_ERROR('P')));
  });

  it('공백을 제거해도 유효하지 않은 값은 여전히 거부한다', () => {
    expect(() => parsePort({ API_PORT: ' abc ' }, 'API_PORT', 3000)).toThrow(PORT_ERROR('API_PORT'));
  });

  it('오류 메시지에 입력 값이나 fallback을 포함하지 않는다', () => {
    const secret = 'example-leaked-value';
    let message = '';
    try {
      parsePort({ WEB_DEV_PORT: secret, OTHER_SECRET: 'example-other-value' }, 'WEB_DEV_PORT', 5173);
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toBe(PORT_ERROR('WEB_DEV_PORT'));
    expect(message).not.toContain(secret);
    expect(message).not.toContain('example-other-value');

    try {
      parsePort({ P: '70000' }, 'P', 4321);
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).not.toContain('70000');
    expect(message).not.toContain('4321');
  });
});

describe('resolveProxyHost', () => {
  it.each([
    [undefined, '127.0.0.1'],
    ['127.0.0.1', '127.0.0.1'],
    ['127.0.0.2', '127.0.0.2'],
    ['127.1.2.3', '127.1.2.3'],
    ['localhost', 'localhost'],
    ['LOCALHOST', 'localhost'],
    [' localhost ', 'localhost'],
    ['::1', '[::1]'],
    ['[::1]', '[::1]'],
    ['0.0.0.0', '127.0.0.1'],
    ['::', '127.0.0.1'],
    ['', '127.0.0.1'],
    ['   ', '127.0.0.1'],
    ['192.0.2.10', '127.0.0.1'],
    ['198.51.100.1', '127.0.0.1'],
    ['example.com', '127.0.0.1'],
    ['127.0.0.1.evil.example', '127.0.0.1'],
    ['localhost.evil.example', '127.0.0.1'],
    ['128.0.0.1', '127.0.0.1'],
  ])('API_HOST=%j -> 프록시 호스트 %s', (apiHost, expected) => {
    expect(resolveProxyHost(apiHost)).toBe(expected);
  });
});

describe('resolveWebServerEnv', () => {
  it('아무것도 설정하지 않으면 기본값(5173 / 4173 / http://127.0.0.1:3000)을 쓴다', () => {
    expect(resolveWebServerEnv({})).toEqual({
      devPort: 5173,
      previewPort: 4173,
      apiProxyTarget: 'http://127.0.0.1:3000',
    });
  });

  it('WEB_DEV_PORT, WEB_PREVIEW_PORT, API_PORT, API_HOST 재정의를 반영한다', () => {
    expect(
      resolveWebServerEnv({ WEB_DEV_PORT: '5200', WEB_PREVIEW_PORT: '4200', API_PORT: '3100', API_HOST: 'localhost' }),
    ).toEqual({
      devPort: 5200,
      previewPort: 4200,
      apiProxyTarget: 'http://localhost:3100',
    });
  });

  it('API_HOST가 0.0.0.0이면 프록시는 127.0.0.1로 접속한다', () => {
    expect(resolveWebServerEnv({ API_HOST: '0.0.0.0', API_PORT: '3001' }).apiProxyTarget).toBe('http://127.0.0.1:3001');
  });

  it('API_HOST가 ::1이면 대괄호로 감싼 IPv6 대상을 만든다', () => {
    expect(resolveWebServerEnv({ API_HOST: '::1' }).apiProxyTarget).toBe('http://[::1]:3000');
  });

  it('빈 값/공백뿐인 값은 미설정으로 보고 기본값을 쓴다 (api의 dropEmpty와 같다)', () => {
    expect(resolveWebServerEnv({ WEB_DEV_PORT: '', WEB_PREVIEW_PORT: '  ', API_PORT: '', API_HOST: '' })).toEqual({
      devPort: 5173,
      previewPort: 4173,
      apiProxyTarget: 'http://127.0.0.1:3000',
    });
  });

  it('값 앞뒤 공백은 제거한다', () => {
    expect(resolveWebServerEnv({ WEB_DEV_PORT: ' 5200 ', API_PORT: ' 3100 ', API_HOST: ' localhost ' })).toEqual({
      devPort: 5200,
      previewPort: 4173,
      apiProxyTarget: 'http://localhost:3100',
    });
  });

  it('일부만 재정의해도 나머지는 기본값이다', () => {
    expect(resolveWebServerEnv({ WEB_PREVIEW_PORT: '8080' })).toEqual({
      devPort: 5173,
      previewPort: 8080,
      apiProxyTarget: 'http://127.0.0.1:3000',
    });
  });

  it('관련 없는 환경 변수(비밀 값 포함)는 결과에 영향을 주지 않고 노출되지 않는다', () => {
    const result = resolveWebServerEnv({ DATABASE_URL: 'postgres://example_user:example_password@127.0.0.1:15432/example_db', POSTGRES_PASSWORD: 'example_password' });
    expect(JSON.stringify(result)).not.toContain('example_password');
    expect(Object.keys(result).sort()).toEqual(['apiProxyTarget', 'devPort', 'previewPort']);
  });

  it.each(['WEB_DEV_PORT', 'WEB_PREVIEW_PORT', 'API_PORT'])('%s가 잘못되면 그 변수 이름으로 오류를 던진다', (name) => {
    expect(() => resolveWebServerEnv({ [name]: 'abc' })).toThrow(PORT_ERROR(name));
    expect(() => resolveWebServerEnv({ [name]: ' 70000 ' })).toThrow(PORT_ERROR(name));
    expect(() => resolveWebServerEnv({ [name]: '65536' })).toThrow(PORT_ERROR(name));
  });

  it('잘못된 포트 오류는 값을 노출하지 않는다', () => {
    expect(() => resolveWebServerEnv({ API_PORT: '3000; rm -rf /' })).toThrow(PORT_ERROR('API_PORT'));
    expect(() => resolveWebServerEnv({ API_PORT: '3000; rm -rf /' })).not.toThrow(/rm -rf/);
  });
});

describe('loadWorkspaceEnv', () => {
  const ENV_PATH = '/ws/.env';

  // 가짜 I/O: files에 있는 경로만 존재하고, parse는 단순 KEY=VALUE 파서다
  function fakeIo(files: Record<string, string>): EnvFileIo & { readonly reads: string[] } {
    const reads: string[] = [];
    return {
      reads,
      readFile: (filePath) => {
        reads.push(filePath);
        return files[filePath];
      },
      parse: (content) =>
        Object.fromEntries(
          content
            .split('\n')
            .filter((line) => line.includes('='))
            .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
        ),
    };
  }

  it('파일이 없으면 process 환경 변수만 돌려준다 (오류 없음)', () => {
    expect(loadWorkspaceEnv(ENV_PATH, { API_PORT: '3100' }, fakeIo({}))).toEqual({ API_PORT: '3100' });
    expect(loadWorkspaceEnv(ENV_PATH, {}, fakeIo({}))).toEqual({});
  });

  it('파일 값을 읽고, 같은 변수는 process 환경 변수가 우선한다', () => {
    const io = fakeIo({ [ENV_PATH]: 'WEB_DEV_PORT=5300\nAPI_PORT=3200\nAPI_HOST=localhost' });
    const merged = loadWorkspaceEnv(ENV_PATH, { API_PORT: '3999', EXTRA: 'x' }, io);
    expect(merged).toEqual({ WEB_DEV_PORT: '5300', API_PORT: '3999', API_HOST: 'localhost', EXTRA: 'x' });
  });

  it('지정한 .env 경로 하나만 읽는다 (.env.local 등 다른 파일은 읽지 않는다)', () => {
    const io = fakeIo({ [ENV_PATH]: 'A=1' });
    loadWorkspaceEnv(ENV_PATH, {}, io);
    expect(io.reads).toEqual([ENV_PATH]);
  });

  it('process 환경 변수 객체와 파일 파싱 결과를 변경하지 않는다', () => {
    const processEnv = Object.freeze({ API_PORT: '3999' });
    const fileEnv = Object.freeze({ API_PORT: '3200', WEB_DEV_PORT: '5300' });
    const io: EnvFileIo = { readFile: () => 'ignored', parse: () => fileEnv };
    const merged = loadWorkspaceEnv(ENV_PATH, processEnv, io);
    expect(merged).toEqual({ API_PORT: '3999', WEB_DEV_PORT: '5300' });
    expect(processEnv).toEqual({ API_PORT: '3999' });
    expect(fileEnv).toEqual({ API_PORT: '3200', WEB_DEV_PORT: '5300' });
    expect(merged).not.toBe(processEnv);
  });

  it('읽기 오류는 오류 코드만 담은 메시지로 던지고 값은 노출하지 않는다', () => {
    const cause = Object.assign(new Error('EACCES: permission denied, open /ws/.env DB_PASSWORD=example-secret-value'), { code: 'EACCES' });
    const io: EnvFileIo = {
      readFile: () => {
        throw cause;
      },
      parse: () => ({}),
    };
    let caught: unknown;
    try {
      loadWorkspaceEnv(ENV_PATH, { SECRET: 'example-env-secret' }, io);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = caught instanceof Error ? caught.message : '';
    expect(message).toBe('cannot read .env (EACCES)');
    expect(message).not.toContain('example-secret-value');
    expect(message).not.toContain('example-env-secret');
  });

  it('코드가 없는 오류나 파싱 오류도 값 없이 일반 메시지로 던진다', () => {
    const io: EnvFileIo = {
      readFile: () => 'KEY=value-that-must-not-leak',
      parse: () => {
        throw new Error('bad line: KEY=value-that-must-not-leak');
      },
    };
    expect(() => loadWorkspaceEnv(ENV_PATH, {}, io)).toThrow('cannot read .env (read failed)');
    expect(() => loadWorkspaceEnv(ENV_PATH, {}, io)).not.toThrow(/must-not-leak/);
  });

  it('로드한 환경은 resolveWebServerEnv로 이어진다 (파일 값 + process 우선)', () => {
    const io = fakeIo({ [ENV_PATH]: 'WEB_DEV_PORT=5300\nWEB_PREVIEW_PORT=4300\nAPI_PORT=3200' });
    const env = loadWorkspaceEnv(ENV_PATH, { API_PORT: '3999' }, io);
    expect(resolveWebServerEnv(env)).toEqual({ devPort: 5300, previewPort: 4300, apiProxyTarget: 'http://127.0.0.1:3999' });
  });
});
