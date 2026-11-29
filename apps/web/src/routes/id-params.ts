import type { z } from 'zod';

// `$id` 경로 파라미터를 브랜드 ID 스키마로 검증한다.
// parse가 false를 반환하면 라우터는 이 라우트를 일치하지 않은 것으로 보고 루트의 notFoundComponent(404)를 보여준다.
// (notFound()를 throw하지 않는다: only-throw-error 규칙과 라우트 선택 동작 때문)
// 스키마 타입 전체를 제네릭으로 받는다: z.ZodType<TId, string>으로 받으면 브랜드가 빠진 string으로 추론된다.
export function idParams<TSchema extends z.ZodType<string, string>>(schema: TSchema) {
  type Id = z.output<TSchema>;
  return {
    parse: ({ id }: { readonly id: string }): { readonly id: Id } | false => {
      const parsed = schema.safeParse(id);
      return parsed.success ? { id: parsed.data } : false;
    },
    stringify: ({ id }: { readonly id: Id }): { readonly id: string } => ({ id }),
  };
}
