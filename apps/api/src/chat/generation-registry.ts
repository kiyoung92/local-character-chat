import { HttpStatus, Injectable } from '@nestjs/common';
import { API_ERROR_CODES } from '@lcc/shared';
import type { MessageId } from '@lcc/shared';

import { ApiHttpException } from '../common/api-http.exception.js';

export const SHUTTING_DOWN_MESSAGE = '서버가 종료되는 중입니다. 잠시 후 다시 시도하세요.';

// 종료 중 새 전송/스트림 거부 (503 SERVICE_UNAVAILABLE)
export function shuttingDownException(): ApiHttpException {
  return new ApiHttpException(HttpStatus.SERVICE_UNAVAILABLE, API_ERROR_CODES.SERVICE_UNAVAILABLE, SHUTTING_DOWN_MESSAGE);
}

// 이 프로세스에서 살아 있는 생성 작업 목록 (assistant 메시지 ID 기준).
// 전송 트랜잭션 전에 reserve하므로, 막 커밋된 streaming 리프를 다른 전송이 "주인 없음"으로 오판하지 않는다.
// 단일 api 인스턴스 전제: 다른 프로세스의 생성은 알지 못한다.
// 종료가 시작되면(beginShutdown) 새 전송·스트림을 거부하고, 그 뒤에 시작되는 러너도 바로 중단한다.
// (Nest beforeApplicationShutdown은 HTTP 서버가 멈추기 전에 실행되므로 종료 대기 중에도 요청이 들어올 수 있다)
@Injectable()
export class GenerationRegistry {
  // 값: 러너가 시작되면 그 AbortController, 예약만 된 상태면 null
  private readonly live = new Map<MessageId, AbortController | null>();
  private shutdownReason: Error | undefined;

  get shuttingDown(): boolean {
    return this.shutdownReason !== undefined;
  }

  // 종료 시작: 실행 중인 러너를 reason으로 중단하고, 이후 activate되는 러너도 같은 reason으로 즉시 중단한다.
  // 중단한 러너 수를 돌려준다
  beginShutdown(reason: Error): number {
    this.shutdownReason ??= reason;
    return this.abortAll(this.shutdownReason);
  }

  reserve(id: MessageId): void {
    if (this.live.has(id)) {
      throw new Error('generation is already registered');
    }
    this.live.set(id, null);
  }

  activate(id: MessageId, controller: AbortController): void {
    this.live.set(id, controller);
    if (this.shutdownReason !== undefined && !controller.signal.aborted) {
      controller.abort(this.shutdownReason);
    }
  }

  // 저장소 콜백으로 넘기므로 화살표 함수로 this를 고정한다
  readonly isLive = (id: MessageId): boolean => this.live.has(id);

  release(id: MessageId): void {
    this.live.delete(id);
  }

  get size(): number {
    return this.live.size;
  }

  // 실행 중인 모든 러너를 reason으로 중단한다 (종료 처리용). 중단한 러너 수를 돌려준다
  abortAll(reason: Error): number {
    let aborted = 0;
    for (const controller of this.live.values()) {
      if (controller !== null && !controller.signal.aborted) {
        controller.abort(reason);
        aborted += 1;
      }
    }
    return aborted;
  }
}
