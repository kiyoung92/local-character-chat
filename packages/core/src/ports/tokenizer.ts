import type { LlmChatMessage } from './llm-provider.js';

// 토큰 계산 포트.
// 구현은 @lcc/adapters가 맡는다 (@huggingface/tokenizers로 `make tokenizers`가 내려받은 로컬 토크나이저 파일을 읽는다).
// 실제 사용량은 Ollama 응답의 prompt_eval_count로 보정한다.

// 평문 토큰 수만 세는 최소 포트 (캐릭터 정의 토큰 추정 등)
export interface TokenCounter {
  // 토크나이저 식별자 (예: Qwen/Qwen3-8B, 휴리스틱이면 'heuristic')
  readonly modelId: string;
  // 특수 토큰을 붙이지 않은 text의 토큰 수
  count(text: string): number;
}

export interface Tokenizer extends TokenCounter {
  // 채팅 템플릿 오버헤드를 포함한 메시지 목록의 토큰 수
  countMessages(messages: readonly LlmChatMessage[]): number;
}
