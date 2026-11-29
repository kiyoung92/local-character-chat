import type { UserId } from '@lcc/shared';

// 현재 사용자 포트 (로컬: 고정 local 사용자, 프로덕션: 인증 서비스)

export interface CurrentUser {
  get(): UserId;
}
