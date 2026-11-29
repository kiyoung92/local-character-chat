import { KafkaContainer } from '@testcontainers/kafka';
import type { StartedKafkaContainer } from '@testcontainers/kafka';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';

// 통합 테스트용 컨테이너 이미지와 시작 헬퍼. 이미지 태그는 이 파일의 상수 하나로만 관리한다.
export const CONTAINER_IMAGES = {
  // docker-compose.yml의 postgres 이미지와 반드시 같은 태그를 쓴다
  postgres: 'pgvector/pgvector:0.8.7-pg16',
  // @testcontainers/kafka 12.2.2의 KafkaContainer는 confluentinc/cp-kafka 이미지의
  // /etc/confluent/docker/run 시작 스크립트에 의존하므로 apache/kafka 이미지는 쓸 수 없다.
  // cp-kafka 8.x는 KRaft 전용(Apache Kafka 4.x 기반)이며 8.0.0 이상이면 KRaft 모드가 자동 선택된다.
  kafka: 'confluentinc/cp-kafka:8.4.1',
} as const;

export const KAFKA_HEAP_OPTS = '-Xmx256m -Xms256m';

// KafkaContainer가 호스트로 노출하는 PLAINTEXT 리스너 포트 (컨테이너 내부 값)
export const KAFKA_PLAINTEXT_PORT = 9093;

export const TEST_POSTGRES_DATABASE = 'lcc_test';
export const TEST_POSTGRES_USER = 'example_user';
export const TEST_POSTGRES_PASSWORD = 'example_test_password';

export interface PostgresTestContainer {
  readonly container: StartedPostgreSqlContainer;
  readonly url: string;
}

export interface KafkaTestContainer {
  readonly container: StartedKafkaContainer;
  // 호스트에서 접근 가능한 host:port 형식의 브로커 주소
  readonly brokers: string;
}

export async function startPostgres(): Promise<PostgresTestContainer> {
  const container = await new PostgreSqlContainer(CONTAINER_IMAGES.postgres)
    .withDatabase(TEST_POSTGRES_DATABASE)
    .withUsername(TEST_POSTGRES_USER)
    .withPassword(TEST_POSTGRES_PASSWORD)
    .start();
  return { container, url: container.getConnectionUri() };
}

export async function startKafka(): Promise<KafkaTestContainer> {
  const container = await new KafkaContainer(CONTAINER_IMAGES.kafka)
    .withKraft()
    .withEnvironment({ KAFKA_HEAP_OPTS })
    .start();
  return { container, brokers: `${container.getHost()}:${container.getMappedPort(KAFKA_PLAINTEXT_PORT).toString()}` };
}
