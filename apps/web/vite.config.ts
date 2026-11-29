import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { loadWorkspaceEnv, resolveWebServerEnv } from './vite.env.ts';

// 워크스페이스 루트(apps/web 기준 두 단계 위). api/worker와 같은 루트 .env를 같은 규칙으로 읽는다.
const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));

// Vite 루트(= 기본 envDir)를 이 설정 파일이 있는 apps/web으로 고정한다.
// 지정하지 않으면 실행 위치(cwd)가 Vite 루트가 되어, 워크스페이스 루트에서 실행할 때 Vite가 루트 .env를 직접 읽고
// 그 안의 NODE_ENV=development 때문에 `vite build`가 개발 빌드가 된다.
const webRoot = fileURLToPath(new URL('.', import.meta.url));

// 파일이 없으면 undefined (api와 같이 .env가 없어도 기본값으로 동작한다)
const readOptionalFile = (filePath: string): string | undefined =>
  existsSync(filePath) ? readFileSync(filePath, 'utf8') : undefined;

// 개발 서버는 루프백에만 바인딩하고, /api는 프록시로 API 서버에 넘긴다 (CORS 없음)
export default defineConfig(() => {
  // 루트 .env + process.env(우선)에서 포트/프록시 대상만 계산한다. 이 값은 설정 파일(서버 측)에서만 쓰며
  // 클라이언트 번들에 들어가지 않는다. Vite의 loadEnv/envDir는 쓰지 않는다 (이유는 vite.env.ts 참고).
  const env = loadWorkspaceEnv(path.join(workspaceRoot, '.env'), process.env, {
    readFile: readOptionalFile,
    parse: parseEnv,
  });
  const { devPort, previewPort, apiProxyTarget } = resolveWebServerEnv(env);

  return {
    root: webRoot,
    plugins: [react(), tailwindcss()],
    server: {
      // LAN에 노출하지 않도록 호스트는 환경 변수로 바꿀 수 없게 고정한다
      host: '127.0.0.1',
      port: devPort,
      strictPort: true,
      proxy: {
        // changeOrigin을 명시적으로 끈다: 브라우저의 원래 Host(127.0.0.1:WEB_DEV_PORT / localhost:WEB_DEV_PORT)가
        // 그대로 API에 전달되어야 API의 Host 허용 목록(API_PORT × WEB_DEV_PORT)이 적용된다.
        // DNS 리바인딩 방어가 깨지므로 server.allowedHosts는 절대 true로 설정하지 않는다.
        '/api': {
          target: apiProxyTarget,
          changeOrigin: false,
        },
      },
    },
    preview: {
      // preview를 통한 /api 호출은 지원하지 않는다: Host가 127.0.0.1:WEB_PREVIEW_PORT로 전달되는데
      // api Host 허용 목록에는 preview 포트가 없어 421이 반환된다.
      // 이를 우회하려고 changeOrigin을 켜거나 allowedHosts를 true로 설정하지 않는다 (DNS 리바인딩 방어가 깨진다).
      host: '127.0.0.1',
      port: previewPort,
      strictPort: true,
    },
  };
});
