// 입력창 키 규칙 (DQ4-A)
// - 데스크톱: Enter = 보내기, Shift+Enter = 줄바꿈
// - IME 조합 중(isComposing, 또는 조합 중 keyCode 229)의 Enter는 조합 확정이므로 보내지 않는다
// - 터치(거친 포인터) 기기: Enter = 줄바꿈, 보내기는 버튼으로만

export interface ComposerKeyEvent {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
}

// 일부 브라우저는 조합 중인 키 입력의 keyCode를 229로 보낸다 (isComposing이 false여도)
const IME_PROCESS_KEY_CODE = 229;

export function shouldSubmit(event: ComposerKeyEvent, isCoarsePointer: boolean): boolean {
  return (
    event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== IME_PROCESS_KEY_CODE && !isCoarsePointer
  );
}

const COARSE_POINTER_QUERY = '(pointer: coarse)';

// 주 포인터가 거친 포인터(터치)인지. matchMedia가 없는 환경(jsdom 등)에서는 false
export function isCoarsePointer(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(COARSE_POINTER_QUERY).matches;
}

// keyCode는 폐기 예정(deprecated) 속성이지만, Safari는 IME 조합을 확정하는 Enter를 isComposing false + keyCode 229로 보낸다.
// 이를 구분할 다른 표준 신호가 없어 속성 값을 그대로 읽는다 (없거나 숫자가 아니면 0).
export function legacyKeyCode(event: KeyboardEvent): number {
  const value: unknown = Reflect.get(event, 'keyCode');
  return typeof value === 'number' ? value : 0;
}
