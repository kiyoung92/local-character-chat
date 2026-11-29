// 페르소나 화면 공통 문구

export const SAVE_FAILED_MESSAGE = '저장하지 못했습니다. 잠시 후 다시 시도하세요.';
export const DELETE_FAILED_MESSAGE = '삭제하지 못했습니다. 잠시 후 다시 시도하세요.';
export const SAVED_STATUS = '저장했습니다';
export const DELETED_STATUS = '삭제했습니다';
export const ALREADY_DELETED_STATUS = '이미 삭제된 페르소나입니다';

const DESCRIPTION_EXCERPT_LENGTH = 100;

// 설명 앞부분 100자(코드 포인트 기준)만 보여준다. 잘렸으면 "…"을 붙인다.
export function excerpt(text: string): string {
  const chars = Array.from(text);
  return chars.length > DESCRIPTION_EXCERPT_LENGTH ? `${chars.slice(0, DESCRIPTION_EXCERPT_LENGTH).join('')}…` : text;
}
