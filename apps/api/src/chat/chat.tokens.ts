// 채팅 모듈 DI 토큰 (테스트가 overrideProvider로 바꾸는 지점)

// @lcc/db ChatRepository (전송 트랜잭션, 생성 결과 저장, 부팅 정리)
export const CHAT_REPOSITORY = Symbol('CHAT_REPOSITORY');
