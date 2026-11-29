import { Module } from '@nestjs/common';
import { createKafka } from '@lcc/adapters';
import type { Kafka, ServerEnv } from '@lcc/adapters';
import type { Logger } from 'pino';

import { ROOT_LOGGER, SERVER_ENV } from '../config/env.module.js';

export const KAFKA_CLIENT = Symbol('KAFKA_CLIENT');

// Kafka 클라이언트 팩토리만 제공한다. admin/producer 연결과 해제는 사용하는 쪽이 책임진다.
@Module({
  providers: [
    {
      provide: KAFKA_CLIENT,
      inject: [SERVER_ENV, ROOT_LOGGER],
      useFactory: (env: ServerEnv, logger: Logger): Kafka =>
        createKafka({ clientId: `${env.kafkaClientId}-api`, brokers: env.kafkaBrokers }, logger),
    },
  ],
  exports: [KAFKA_CLIENT],
})
export class KafkaModule {}
