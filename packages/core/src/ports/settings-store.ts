import type { AppSettingKey, AppSettings, Result } from '@lcc/shared';

import type { PortError } from './errors.js';

// 전역 설정 포트 (로컬: app_settings + LISTEN/NOTIFY, 프로덕션: 설정 서비스/Redis).
// get은 메모리 캐시에서 동기로 읽고, 변경은 알림으로 재시작 없이 반영된다.

export type SettingsChange = {
  readonly [K in AppSettingKey]: { readonly key: K; readonly value: AppSettings[K] };
}[AppSettingKey];

export type SettingsChangeListener = (change: SettingsChange) => void;

export interface SettingsStore {
  get<K extends AppSettingKey>(key: K): AppSettings[K];
  set<K extends AppSettingKey>(key: K, value: AppSettings[K], signal: AbortSignal): Promise<Result<void, PortError>>;
  // 구독 해제 함수를 반환한다
  onChange(listener: SettingsChangeListener): () => void;
}
