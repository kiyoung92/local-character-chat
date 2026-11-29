import { KafkaJS } from '@confluentinc/kafka-javascript';
import type { DesiredTopic, Kafka, KafkaAdmin } from '@lcc/adapters';
import { createDbClient } from '@lcc/db';
import type { DbClient } from '@lcc/db';
import { pino } from 'pino';
import type { Logger } from 'pino';

// worker 단위 테스트용 대역: 호출 순서를 기록하는 Kafka/DB 가짜 구현

export interface LogRecord {
  readonly level: number;
  readonly msg: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export const PINO_LEVEL = { info: 30, warn: 40, error: 50 } as const;

// 로그를 메모리에 모으는 pino 인스턴스
export function captureLogger(): { readonly logger: Logger; readonly records: LogRecord[] } {
  const records: LogRecord[] = [];
  const logger: Logger = pino(
    { level: 'trace' },
    {
      write(line: string): void {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === 'object' && parsed !== null && 'level' in parsed && 'msg' in parsed) {
          const { level, msg, ...fields } = Object.fromEntries(Object.entries(parsed));
          if (typeof level === 'number' && typeof msg === 'string') {
            records.push({ level, msg, fields });
          }
        }
      },
    },
  );
  return { logger, records };
}

function unsupported(name: string): () => Promise<never> {
  return () => Promise.reject(new Error(`${name} is not implemented by the fake`));
}

function noopKafkaLogger(): KafkaJS.Logger {
  const logger: KafkaJS.Logger = {
    error: () => undefined,
    warn: () => undefined,
    info: () => undefined,
    debug: () => undefined,
    namespace: () => logger,
    setLogLevel: () => undefined,
  };
  return logger;
}

export interface FakeKafkaBehavior {
  // 기존 토픽 이름 (listTopics 응답)
  readonly existingTopics?: readonly string[];
  readonly producerConnect?: () => Promise<void>;
  readonly adminConnect?: () => Promise<void>;
  readonly listTopics?: () => Promise<string[]>;
  readonly producerDisconnect?: () => Promise<void>;
  readonly adminDisconnect?: () => Promise<void>;
}

export interface FakeKafka {
  readonly kafka: Kafka;
  // 호출 순서 기록 (예: 'producer.connect')
  readonly events: string[];
  // kafka.producer()/kafka.admin()으로 실제 만들어진 객체 수 (부팅 중단 시 자원을 만들지 않았는지 확인)
  readonly created: { producers: number; admins: number };
}

export function createFakeKafka(events: string[], behavior: FakeKafkaBehavior = {}): FakeKafka {
  const created = { producers: 0, admins: 0 };
  const admin = (): KafkaAdmin => ({
    connect: () => {
      events.push('admin.connect');
      return behavior.adminConnect?.() ?? Promise.resolve();
    },
    disconnect: () => {
      events.push('admin.disconnect');
      return behavior.adminDisconnect?.() ?? Promise.resolve();
    },
    listTopics: () => {
      events.push('admin.listTopics');
      return behavior.listTopics?.() ?? Promise.resolve([...(behavior.existingTopics ?? [])]);
    },
    createTopics: unsupported('createTopics'),
    deleteTopics: unsupported('deleteTopics'),
    clusterId: unsupported('clusterId'),
    listGroups: unsupported('listGroups'),
    describeGroups: unsupported('describeGroups'),
    deleteGroups: unsupported('deleteGroups'),
    fetchOffsets: unsupported('fetchOffsets'),
    deleteTopicRecords: unsupported('deleteTopicRecords'),
    fetchTopicMetadata: unsupported('fetchTopicMetadata'),
    fetchTopicOffsets: unsupported('fetchTopicOffsets'),
    fetchTopicOffsetsByTimestamp: unsupported('fetchTopicOffsetsByTimestamp'),
  });

  const producer = <K, V>(): KafkaJS.Producer<K, V> => ({
    connect: () => {
      events.push('producer.connect');
      return behavior.producerConnect?.() ?? Promise.resolve();
    },
    disconnect: () => {
      events.push('producer.disconnect');
      return behavior.producerDisconnect?.() ?? Promise.resolve();
    },
    logger: noopKafkaLogger,
    setSaslCredentialProvider: () => undefined,
    dependentAdmin: admin,
    send: unsupported('send'),
    sendBatch: unsupported('sendBatch'),
    flush: unsupported('flush'),
    clusterId: unsupported('clusterId'),
    transaction: unsupported('transaction'),
    commit: unsupported('commit'),
    abort: unsupported('abort'),
    sendOffsets: unsupported('sendOffsets'),
    isActive: () => true,
  });

  // 실제 Kafka 클래스를 상속해 필요한 메서드만 대체한다 (생성만으로는 브로커에 연결하지 않는다)
  class FakeKafkaClient extends KafkaJS.Kafka {
    override producer<K = Buffer | string, V = Buffer | string>(): KafkaJS.Producer<K, V> {
      created.producers += 1;
      return producer<K, V>();
    }

    override consumer(): never {
      throw new Error('consumer is not implemented by the fake');
    }

    override admin(): KafkaAdmin {
      created.admins += 1;
      return admin();
    }
  }
  return { kafka: new FakeKafkaClient(), events, created };
}

export interface FakeDb {
  readonly db: DbClient;
  readonly queries: string[];
}

// 실제 pg Pool(연결하지 않음)에 query와 종료만 가로채는 DbClient
export interface FakeDbOptions {
  readonly queryError?: Error;
  // 주어지면 쿼리가 이 promise가 끝날 때까지 대기한다 (reject하면 쿼리 실패). 단계 도중 stop() 테스트용.
  readonly queryGate?: () => Promise<void>;
}

export function createFakeDb(events: string[], options: FakeDbOptions = {}): FakeDb {
  const real = createDbClient('postgres://example_user:example_password@127.0.0.1:1/example_db');
  const queries: string[] = [];
  // pg.Pool.query는 콜백/프로미스 오버로드가 섞여 있어 spyOn 대신 속성을 직접 교체한다
  const query = (text: unknown) => {
    queries.push(typeof text === 'string' ? text : 'non-string query');
    events.push('pg.query');
    if (options.queryError !== undefined) {
      return Promise.reject(options.queryError);
    }
    const result = { rows: [], command: 'SELECT', rowCount: 1, oid: 0, fields: [] };
    if (options.queryGate !== undefined) {
      return options.queryGate().then(() => result);
    }
    return Promise.resolve(result);
  };
  Object.defineProperty(real.pool, 'query', { value: query, configurable: true, writable: true });
  const db: DbClient = {
    pool: real.pool,
    db: real.db,
    close: () => {
      events.push('pool.end');
      return Promise.resolve();
    },
  };
  return { db, queries };
}

export function desiredTopic(name: string): DesiredTopic {
  return { name, partitions: 3, replicationFactor: 1, configEntries: [{ name: 'retention.ms', value: '1' }] };
}
