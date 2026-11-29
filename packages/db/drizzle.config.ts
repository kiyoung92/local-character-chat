import { defineConfig } from 'drizzle-kit';

// 마이그레이션 SQL 생성 전용 설정. NodeNext `.js` import 해석 문제를 피하려고 빌드 결과물을 읽으므로
// `pnpm build` 이후에 drizzle-kit generate/check를 실행한다. DB 접속 정보는 필요 없다.
export default defineConfig({
  dialect: 'postgresql',
  schema: './dist/schema/index.js',
  out: './migrations',
  strict: true,
  verbose: true,
});
