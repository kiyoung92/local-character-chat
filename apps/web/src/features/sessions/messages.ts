// 대화(세션) 화면 공통 문구

// 새 대화 대화상자
export const NEW_SESSION_LABEL = '새 대화';
export const START_SESSION_LABEL = '대화 시작';
export const STARTING_SESSION_LABEL = '시작하는 중…';
export const CANCEL_LABEL = '취소';
export const PERSONA_LABEL = '페르소나';
export const NO_PERSONA_LABEL = '페르소나 없음';
export const PERSONA_LIST_LOAD_FAILED_MESSAGE = '페르소나 목록을 불러오지 못했습니다.';
export const MODEL_LABEL = '모델';
export const DEFAULT_MODEL_SUFFIX = '(기본)';
export const UNINSTALLED_MODEL_SUFFIX = '(미설치)';
export const FALLBACK_MODEL_LABEL = '기본 모델';
export const UNINSTALLED_MODEL_HINT = '미설치 모델은 터미널에서 ollama pull <모델>로 설치할 수 있습니다.';
export const OLLAMA_DOWN_WARNING = 'Ollama에 연결할 수 없어 설치 여부를 확인하지 못했습니다';
export const GREETING_LEGEND = '첫 인사';
export const PRIMARY_GREETING_LABEL = '첫 인사';
export const EMPTY_GREETING_PREVIEW = '첫 인사가 없습니다.';
export const NO_GREETING_MESSAGE = '이 캐릭터에는 첫 인사가 없습니다.';
export const SHOW_FULL_LABEL = '전체 보기';
export const COLLAPSE_LABEL = '접기';

export function alternateGreetingLabel(index: number): string {
  return `대체 인사 ${String(index)}`;
}

// 생성 오류
export const CREATE_CONFLICT_MESSAGE = '캐릭터가 다른 곳에서 수정되었습니다. 최신 내용을 다시 불러왔으니 확인한 뒤 시작하세요.';
export const CREATE_CHARACTER_NOT_FOUND_MESSAGE = '이 캐릭터는 삭제되었습니다.';
export const CREATE_PERSONA_NOT_FOUND_MESSAGE = '선택한 페르소나가 삭제되었습니다. 다른 페르소나를 선택하세요.';
export const CREATE_MODEL_INVALID_MESSAGE = '선택한 모델을 사용할 수 없습니다. 다른 모델을 선택하세요.';
export const CREATE_FAILED_MESSAGE = '대화를 시작하지 못했습니다. 잠시 후 다시 시도하세요.';

// 대화 화면
export const SESSION_LOAD_FAILED_MESSAGE = '대화를 불러오지 못했습니다.';
export const SESSION_NOT_FOUND_TITLE = '대화를 찾을 수 없습니다';
export const SESSION_NOT_FOUND_DESCRIPTION = '삭제되었거나 존재하지 않는 대화입니다.';
export const GO_HOME_LABEL = '홈으로 이동';
export const EDIT_TITLE_LABEL = '제목 수정';
export const TITLE_INPUT_LABEL = '대화 제목';
export const SAVE_LABEL = '저장';
export const SAVING_LABEL = '저장 중…';
export const TITLE_SAVE_FAILED_MESSAGE = '제목을 저장하지 못했습니다. 잠시 후 다시 시도하세요.';
export const MODEL_CHANGE_FAILED_MESSAGE = '모델을 바꾸지 못했습니다. 잠시 후 다시 시도하세요.';
export const MODEL_LIST_LOAD_FAILED_MESSAGE = '모델 목록을 불러오지 못했습니다.';
export const CHARACTER_META_LABEL = '캐릭터';
export const PERSONA_META_LABEL = '페르소나';
export const DELETE_SESSION_LABEL = '대화 삭제';
export const DELETE_CONFIRM_LABEL = '삭제';
export const IRREVERSIBLE_MESSAGE = '되돌릴 수 없습니다.';
export const SESSION_ALREADY_DELETED_STATUS = '이미 삭제된 대화입니다.';
export const NO_MESSAGES_MESSAGE = '아직 메시지가 없습니다.';
export const MESSAGES_LOAD_FAILED_MESSAGE = '메시지를 불러오지 못했습니다.';
export const SENDING_UNSUPPORTED_NOTE = '메시지 전송은 아직 지원되지 않습니다';

// 대화 목록
export const SESSION_LIST_LOAD_FAILED_MESSAGE = '대화 목록을 불러오지 못했습니다.';
export const NO_SESSIONS_MESSAGE = '아직 대화가 없습니다.';

export function modelChangedStatus(profileId: string): string {
  return `다음 응답부터 ${profileId}을 사용합니다`;
}

export function unknownModelLabel(profileId: string): string {
  return `알 수 없는 모델 (${profileId})`;
}

export function deleteSessionQuestion(title: string): string {
  return `‘${title}’ 대화를 삭제할까요?`;
}

export function sessionDeletedStatus(title: string): string {
  return `‘${title}’ 대화를 삭제했습니다.`;
}
