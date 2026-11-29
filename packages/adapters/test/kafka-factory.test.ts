import { KafkaJS } from '@confluentinc/kafka-javascript';
import { pino } from 'pino';
import type { Logger } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createIdempotentProducer, createKafka, createKafkaLogger } from '../src/index.js';

interface LogRecord {
  readonly level: number;
  readonly msg: string;
  readonly component?: string;
  readonly kafka?: unknown;
}

// 로그를 메모리에 모으는 pino 인스턴스
function captureLogger(): { readonly logger: Logger; readonly records: LogRecord[] } {
  const records: LogRecord[] = [];
  const logger: Logger = pino(
    { level: 'trace' },
    {
      write(line: string): void {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === 'object' && parsed !== null && 'level' in parsed && 'msg' in parsed) {
          const { level, msg } = parsed;
          if (typeof level === 'number' && typeof msg === 'string') {
            records.push({
              level,
              msg,
              ...('component' in parsed && typeof parsed.component === 'string' ? { component: parsed.component } : {}),
              ...('kafka' in parsed ? { kafka: parsed.kafka } : {}),
            });
          }
        }
      },
    },
  );
  return { logger, records };
}

type KafkaConstructorConfig = NonNullable<ConstructorParameters<typeof KafkaJS.Kafka>[0]>;

const LEVEL = { trace: 10, debug: 20, warn: 40, error: 50 } as const;

describe('createKafkaLogger', () => {
  it('librdkafka 로그 레벨을 pino 레벨로 낮춰 연결한다 (info -> debug, debug -> trace)', () => {
    const { logger, records } = captureLogger();
    const bridge = createKafkaLogger(logger);

    bridge.error('e', { a: 1 });
    bridge.warn('w', { b: 2 });
    bridge.info('i', { c: 3 });
    bridge.debug('d', { d: 4 });

    expect(records).toEqual([
      { level: LEVEL.error, msg: 'e', component: 'kafka', kafka: { a: 1 } },
      { level: LEVEL.warn, msg: 'w', component: 'kafka', kafka: { b: 2 } },
      { level: LEVEL.debug, msg: 'i', component: 'kafka', kafka: { c: 3 } },
      { level: LEVEL.trace, msg: 'd', component: 'kafka', kafka: { d: 4 } },
    ]);
  });

  it('namespace는 점으로 이어진 하위 로거를 만든다', () => {
    const { logger, records } = captureLogger();
    createKafkaLogger(logger).namespace('admin').warn('hello', {});
    expect(records[0]?.component).toBe('kafka.admin');
  });

  it('setLogLevel은 아무 영향이 없다 (레벨은 생성 시 고정)', () => {
    const { logger, records } = captureLogger();
    const bridge = createKafkaLogger(logger);
    bridge.setLogLevel(KafkaJS.logLevel.ERROR);
    bridge.warn('still logged', {});
    expect(records).toHaveLength(1);
  });
});

describe('createKafka / createIdempotentProducer', () => {
  it('브로커에 연결하지 않고 클라이언트와 producer를 만든다', () => {
    const { logger } = captureLogger();
    const kafka = createKafka({ clientId: 'lcc-test', brokers: ['127.0.0.1:1'] }, logger);
    const producer = createIdempotentProducer(kafka);
    const admin = kafka.admin();

    expect(typeof producer.connect).toBe('function');
    expect(typeof producer.send).toBe('function');
    expect(typeof admin.listTopics).toBe('function');
  });
});

describe('createKafka 클라이언트 설정', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // 실제 Kafka를 상속해 생성자에 전달된 설정을 가로챈다 (브로커에는 연결하지 않는다)
  function captureKafkaConfig(): { readonly configs: KafkaConstructorConfig[] } {
    const configs: KafkaConstructorConfig[] = [];
    const RealKafka = KafkaJS.Kafka;
    class CapturingKafka extends RealKafka {
      constructor(config?: KafkaConstructorConfig) {
        super(config);
        if (config !== undefined) {
          configs.push(config);
        }
      }
    }
    vi.spyOn(KafkaJS, 'Kafka').mockImplementation(CapturingKafka);
    return { configs };
  }

  it('authenticationTimeout을 0으로 설정한다 (PLAINTEXT라 인증 대기를 더하지 않는다)', () => {
    const { configs } = captureKafkaConfig();
    const { logger } = captureLogger();

    createKafka({ clientId: 'lcc-test', brokers: ['127.0.0.1:1'] }, logger);

    expect(configs).toHaveLength(1);
    expect(configs[0]?.kafkaJS?.authenticationTimeout).toBe(0);
  });

  it('연결/요청 제한 시간은 기본 2초이고 설정으로 바꿀 수 있다', () => {
    const { configs } = captureKafkaConfig();
    const { logger } = captureLogger();

    createKafka({ clientId: 'a', brokers: ['127.0.0.1:1'] }, logger);
    createKafka({ clientId: 'b', brokers: ['127.0.0.1:1'], connectionTimeoutMs: 500, requestTimeoutMs: 700 }, logger);

    expect(configs[0]?.kafkaJS).toMatchObject({ connectionTimeout: 2_000, requestTimeout: 2_000, authenticationTimeout: 0 });
    expect(configs[1]?.kafkaJS).toMatchObject({ connectionTimeout: 500, requestTimeout: 700, authenticationTimeout: 0 });
  });
});
