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
export const MESSAGE_LIST_LABEL = '메시지 목록';

// 채팅 입력창과 스트리밍 (M1 I6b)
export const COMPOSER_LABEL = '메시지';
export const SEND_LABEL = '보내기';
export const EMPTY_MESSAGE_REASON = '메시지를 입력하세요.';
export const WAIT_FOR_RESPONSE_REASON = '응답이 끝날 때까지 기다려 주세요.';
export const GENERATING_PLACEHOLDER = '응답을 생성하는 중…';
export const RESPONSE_COMPLETE_ANNOUNCEMENT = '응답이 완료되었습니다';
export const RESPONSE_FAILED_ANNOUNCEMENT = '응답을 만들지 못했습니다';
// D13 정확한 문구 (DQ5: 그 응답에만 일시적으로 보인다)
export const CONTEXT_TRUNCATED_NOTICE = '오래된 대화 일부가 문맥에서 제외되었습니다';
export const LENGTH_LIMIT_NOTE = '최대 길이에 도달해 응답이 끝났습니다.';
export const FAILED_LABEL = '응답 실패';
export const CANCELLED_LABEL = '중단됨';
export const CANCELLED_EMPTY_MESSAGE = '응답이 중단되었습니다';
export const BLOCKED_PLACEHOLDER = '표시할 수 없는 응답입니다.';
export const LOAD_OLDER_LABEL = '이전 메시지 더 보기';
export const CONVERSATION_START_MESSAGE = '대화의 처음입니다';
export const LOAD_OLDER_FAILED_MESSAGE = '이전 메시지를 불러오지 못했습니다.';
export const SEND_FAILED_MESSAGE = '메시지를 보내지 못했습니다. 잠시 후 다시 시도하세요.';
export const STREAM_LOST_MESSAGE = '응답 상태를 확인하지 못했습니다. 페이지를 새로 고쳐 주세요.';
// D4: 다른 창에서 생성 중 (409 GENERATION_IN_PROGRESS)
export const GENERATION_IN_PROGRESS_MESSAGE = '다른 창에서 응답을 만들고 있습니다. 완료된 뒤 다시 보내 주세요.';
// 409 CONFLICT (서버 메시지가 없을 때의 대체 문구)
export const SEND_CONFLICT_MESSAGE = '대화가 다른 곳에서 바뀌었습니다. 최신 메시지를 확인한 뒤 다시 보내 주세요.';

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

// DQ2-A: 이 대화의 모델이 설치되지 않은 것으로 확인되면 보내기를 막고 이 안내를 보인다
export function modelNotInstalledSendHint(model: string): string {
  return `이 대화의 모델(${model})이 설치되어 있지 않습니다. 다른 모델을 선택하거나 터미널에서 ollama pull ${model}로 설치하세요.`;
}
