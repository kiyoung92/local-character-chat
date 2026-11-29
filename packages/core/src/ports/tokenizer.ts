import type { LlmChatMessage } from './llm-provider.js';

// 토큰 계산 포트 (@huggingface/transformers 토크나이저, 응답 prompt_eval_count로 보정)

export interface Tokenizer {
  readonly modelId: string;
  count(text: string): number;
  // 채팅 템플릿 오버헤드를 포함한 메시지 목록의 토큰 수
  countMessages(messages: readonly LlmChatMessage[]): number;
}
