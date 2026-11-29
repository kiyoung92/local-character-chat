import { KafkaJS } from '@confluentinc/kafka-javascript';
import type { Logger as PinoLogger } from 'pino';

// @confluentinc/kafka-javascript(KafkaJS 호환 API) 클라이언트 팩토리.
// librdkafka 로그는 warn 이상만 pino로 전달한다 (재연결 스팸 억제).

export interface KafkaClientConfig {
  readonly clientId: string;
  readonly brokers: readonly string[];
  // 브로커 연결/요청 제한 시간 (ms)
  readonly connectionTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
}

export type Kafka = KafkaJS.Kafka;
export type KafkaAdmin = KafkaJS.Admin;
export type KafkaProducer = KafkaJS.Producer;

// KafkaJS Logger 인터페이스를 pino로 잇는다
export function createKafkaLogger(logger: PinoLogger, namespace = 'kafka'): KafkaJS.Logger {
  const child = logger.child({ component: namespace });
  const bridge: KafkaJS.Logger = {
    error: (message, extra) => {
      child.error({ kafka: extra }, message);
    },
    warn: (message, extra) => {
      child.warn({ kafka: extra }, message);
    },
    info: (message, extra) => {
      child.debug({ kafka: extra }, message);
    },
    debug: (message, extra) => {
      child.trace({ kafka: extra }, message);
    },
    namespace: (name) => createKafkaLogger(logger, `${namespace}.${name}`),
    setLogLevel: () => {
      // 로그 레벨은 생성 시 KafkaJS.logLevel.WARN으로 고정한다
    },
  };
  return bridge;
}

export function createKafka(config: KafkaClientConfig, logger: PinoLogger): Kafka {
  return new KafkaJS.Kafka({
    // 브로커 장애 중 재연결 시도(및 로그) 빈도를 줄인다 (librdkafka 기본값 100ms 시작)
    'reconnect.backoff.ms': 500,
    'reconnect.backoff.max.ms': 5_000,
    kafkaJS: {
      clientId: config.clientId,
      brokers: [...config.brokers],
      connectionTimeout: config.connectionTimeoutMs ?? 2_000,
      // SASL을 쓰지 않으므로(PLAINTEXT) 인증 대기 시간을 더하지 않는다. 라이브러리 기본값(10초)이 더해지면
      // 연결 시도 1회가 socket.connection.setup.timeout.ms(연결+인증) + 1초 = 13초까지 늘어나고, 도달 불가 브로커에서
      // disconnect와 프로세스 종료가 진행 중인 시도가 끝날 때까지 지연된다. SASL을 도입하면 이 값을 다시 정해야 한다.
      authenticationTimeout: 0,
      requestTimeout: config.requestTimeoutMs ?? 2_000,
      logLevel: KafkaJS.logLevel.WARN,
      logger: createKafkaLogger(logger),
    },
  });
}

// 멱등 producer (acks=all). outbox relay가 사용한다.
export function createIdempotentProducer(kafka: Kafka): KafkaProducer {
  return kafka.producer({ kafkaJS: { idempotent: true, acks: -1 } });
}
