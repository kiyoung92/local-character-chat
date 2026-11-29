import { Module } from '@nestjs/common';
import type { CurrentUser } from '@lcc/core';
import { LOCAL_USER_ID } from '@lcc/shared';

// 현재 사용자 포트 구현. 로컬 전용 단계에서는 시드된 고정 local 사용자를 돌려준다 (인증 없음).
export const CURRENT_USER = Symbol('CURRENT_USER');

const localCurrentUser: CurrentUser = {
  get: () => LOCAL_USER_ID,
};

@Module({
  providers: [{ provide: CURRENT_USER, useValue: localCurrentUser }],
  exports: [CURRENT_USER],
})
export class CurrentUserModule {}
