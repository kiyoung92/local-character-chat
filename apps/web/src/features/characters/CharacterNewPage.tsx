import { CharacterEditor } from './editor/CharacterEditor';

// 새 캐릭터 만들기 (데이터 요청 없이 빈 폼을 바로 그린다. 토큰 추정은 정의 필드를 입력해야 요청한다)
export function CharacterNewPage() {
  return <CharacterEditor />;
}
