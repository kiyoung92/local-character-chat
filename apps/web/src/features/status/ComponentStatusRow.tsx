import type { ComponentHealth, OptionalComponentHealth } from '@lcc/shared';
import type { ReactNode } from 'react';

import { StatusBadge } from './StatusBadge';
import { HEALTH_ERROR_LABELS, OPTIONAL_STATUS_LABELS, OPTIONAL_STATUS_TONES, formatLatency } from './labels';

// 구성 요소 행의 메타 정보(dl) 스타일. 오래된 응답이면(group data-stale="true") 행 테두리를 점선으로 바꾼다.
const META_ITEM_CLASS = 'flex flex-wrap gap-x-2';
const META_TERM_CLASS = 'min-w-[5em] text-muted-foreground';
const META_DESC_CLASS = 'm-0 [overflow-wrap:anywhere]';

interface ComponentStatusRowProps {
  readonly name: string;
  readonly health: ComponentHealth;
  readonly children?: ReactNode;
}

// 필수 컴포넌트(PostgreSQL, Kafka, Ollama) 한 줄: 상태, 지연 시간, 정제된 오류
export function ComponentStatusRow({ name, health, children }: ComponentStatusRowProps) {
  return (
    <li
      data-slot="component-row"
      className="rounded-lg border border-border bg-card p-4 text-card-foreground group-data-[stale=true]:border-dashed group-data-[stale=true]:border-muted-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h4 className="m-0 text-base font-semibold">{name}</h4>
        {health.status === 'up' ? (
          <StatusBadge tone="ok" label="정상" />
        ) : (
          <StatusBadge tone="down" label="중단" />
        )}
      </div>
      <dl className="mt-2 mb-0 grid gap-1">
        <div className={META_ITEM_CLASS}>
          <dt className={META_TERM_CLASS}>응답 시간</dt>
          <dd className={META_DESC_CLASS}>{formatLatency(health.latencyMs)}</dd>
        </div>
        {health.status === 'down' ? (
          <div className={META_ITEM_CLASS}>
            <dt className={META_TERM_CLASS}>오류</dt>
            <dd className={`${META_DESC_CLASS} text-status-down-fg`}>
              {HEALTH_ERROR_LABELS[health.error.code]} ({health.error.code}): {health.error.message}
            </dd>
          </div>
        ) : null}
      </dl>
      {children}
    </li>
  );
}

interface OptionalComponentRowProps {
  readonly name: string;
  readonly health: OptionalComponentHealth;
}

// 선택 기능(리랭커, 이미지 생성기) 한 줄: 상태, 제공자, 설명. M0에서는 전체 상태에 영향이 없다.
export function OptionalComponentRow({ name, health }: OptionalComponentRowProps) {
  return (
    <li
      data-slot="component-row"
      className="rounded-lg border border-border bg-card p-4 text-card-foreground group-data-[stale=true]:border-dashed group-data-[stale=true]:border-muted-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h4 className="m-0 text-base font-semibold">{name}</h4>
        <StatusBadge tone={OPTIONAL_STATUS_TONES[health.status]} label={OPTIONAL_STATUS_LABELS[health.status]} />
      </div>
      <dl className="mt-2 mb-0 grid gap-1">
        <div className={META_ITEM_CLASS}>
          <dt className={META_TERM_CLASS}>제공자</dt>
          <dd className={META_DESC_CLASS}>{health.provider}</dd>
        </div>
        {health.detail === undefined ? null : (
          <div className={META_ITEM_CLASS}>
            <dt className={META_TERM_CLASS}>설명</dt>
            <dd className={META_DESC_CLASS}>{health.detail}</dd>
          </div>
        )}
      </dl>
    </li>
  );
}
