import type { EventEnvelope, Result } from '@lcc/shared';

import type { PortError } from './errors.js';

// 이벤트 발행 포트 (Kafka idempotent producer, acks=all). 도메인 코드는 outbox를 거쳐 발행한다.

export interface EventBus {
  publish(topic: string, key: string, envelope: EventEnvelope, signal: AbortSignal): Promise<Result<void, PortError>>;
}
