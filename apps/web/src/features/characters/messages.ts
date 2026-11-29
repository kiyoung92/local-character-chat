// 캐릭터 화면 공통 문구

export const LOADING_MESSAGE = '불러오는 중…';
export const SAVE_FAILED_MESSAGE = '저장하지 못했습니다. 잠시 후 다시 시도하세요.';
export const DELETE_FAILED_MESSAGE = '삭제하지 못했습니다. 잠시 후 다시 시도하세요.';
export const SAVED_STATUS = '저장했습니다';
export const ALREADY_DELETED_STATUS = '이미 삭제된 캐릭터입니다.';
export const CHARACTER_LOAD_FAILED_MESSAGE = '캐릭터를 불러오지 못했습니다.';
export const CHARACTER_LIST_LOAD_FAILED_MESSAGE = '캐릭터 목록을 불러오지 못했습니다.';
export const RETRY_LABEL = '다시 시도';
export const CREATE_CHARACTER_LABEL = '캐릭터 만들기';

// 편집 충돌(409)과 삭제(404)
export const VERSION_CONFLICT_MESSAGE = '다른 곳에서 이 캐릭터가 먼저 저장되었습니다. 입력한 내용은 그대로 있습니다.';
export const LOAD_LATEST_LABEL = '최신 버전 불러오기';
export const LOAD_LATEST_CONFIRM_MESSAGE = '지금 입력한 내용을 버리고 최신 버전을 불러올까요?';
export const LOAD_LATEST_CONFIRM_LABEL = '불러오기';
export const LOAD_LATEST_FAILED_MESSAGE = '최신 버전을 불러오지 못했습니다. 잠시 후 다시 시도하세요.';
export const LOADED_LATEST_STATUS = '최신 버전을 불러왔습니다';
export const CHARACTER_DELETED_MESSAGE = '이 캐릭터는 삭제되었습니다.';
export const RENAME_FAILED_AFTER_PUBLISH_MESSAGE = '내용은 저장했지만 이름을 바꾸지 못했습니다.';

export function deletedStatus(name: string): string {
  return `‘${name}’ 캐릭터를 삭제했습니다.`;
}

// 앞부분 maxLength자(코드 포인트 기준)만 보여준다. 잘렸으면 "…"을 붙인다.
export function excerpt(text: string, maxLength: number): string {
  const chars = Array.from(text);
  return chars.length > maxLength ? `${chars.slice(0, maxLength).join('')}…` : text;
}
