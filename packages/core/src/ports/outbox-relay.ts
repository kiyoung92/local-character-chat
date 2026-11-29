// transactional outbox 릴레이 포트 (로컬: 폴링 + NOTIFY, 프로덕션: Debezium CDC)

export interface OutboxRelay {
  start(): void;
  stop(): Promise<void>;
  // 미발행 행을 한 번 처리하고 발행한 개수를 반환한다
  relayOnce(signal: AbortSignal): Promise<number>;
}
