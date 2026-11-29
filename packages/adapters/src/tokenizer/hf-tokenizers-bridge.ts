import { Tokenizer } from '@huggingface/tokenizers';

// @huggingface/tokenizers 0.2.0 경계.
// 이 패키지의 types/index.d.ts는 확장자 없는 상대 경로로 재내보내기를 해서 moduleResolution NodeNext에서
// 해석되지 않고 Tokenizer가 any가 된다 (skipLibCheck로 오류가 가려진다). 그래서 패키지 타입을 믿지 않고
// unknown으로 받아 런타임에 모양을 확인한 뒤 Reflect로만 호출한다 (any가 이 파일 밖으로 새지 않게 한다).

const TokenizerConstructor: unknown = Tokenizer;

export type IdsLengthEncoder = (text: string) => number;

// tokenizer.json, tokenizer_config.json을 파싱한 객체로 토크나이저를 만든다 (네트워크/파일 접근 없음).
// 반환 함수는 특수 토큰을 붙이지 않은(add_special_tokens: false) 인코딩의 id 개수를 돌려준다.
export function createIdsLengthEncoder(tokenizerJson: object, tokenizerConfig: object): IdsLengthEncoder {
  if (typeof TokenizerConstructor !== 'function') {
    throw new TypeError('@huggingface/tokenizers does not export a Tokenizer class');
  }
  const instance: unknown = Reflect.construct(TokenizerConstructor, [tokenizerJson, tokenizerConfig]);
  if (typeof instance !== 'object' || instance === null) {
    throw new TypeError('Tokenizer constructor returned a non-object');
  }
  const encode: unknown = Reflect.get(instance, 'encode');
  if (typeof encode !== 'function') {
    throw new TypeError('Tokenizer has no encode method');
  }
  return (text) => {
    const encoding: unknown = Reflect.apply(encode, instance, [text, { add_special_tokens: false }]);
    if (typeof encoding !== 'object' || encoding === null) {
      throw new TypeError('Tokenizer.encode returned a non-object');
    }
    const ids: unknown = Reflect.get(encoding, 'ids');
    if (!Array.isArray(ids)) {
      throw new TypeError('Tokenizer.encode returned no ids array');
    }
    return ids.length;
  };
}
