import type { ComponentHealth, OptionalComponentHealth } from '@lcc/shared';
import type { ReactNode } from 'react';

import { StatusBadge } from './StatusBadge';
import { HEALTH_ERROR_LABELS, OPTIONAL_STATUS_LABELS, OPTIONAL_STATUS_TONES, formatLatency } from './labels';

interface ComponentStatusRowProps {
  readonly name: string;
  readonly health: ComponentHealth;
  readonly children?: ReactNode;
}

// 필수 컴포넌트(PostgreSQL, Kafka, Ollama) 한 줄: 상태, 지연 시간, 정제된 오류
export function ComponentStatusRow({ name, health, children }: ComponentStatusRowProps) {
  return (
    <li className="component-row">
      <div className="component-row__header">
        <h4 className="component-row__name">{name}</h4>
        {health.status === 'up' ? (
          <StatusBadge tone="ok" label="정상" />
        ) : (
          <StatusBadge tone="down" label="중단" />
        )}
      </div>
      <dl className="component-row__meta">
        <div className="component-row__meta-item">
          <dt>응답 시간</dt>
          <dd>{formatLatency(health.latencyMs)}</dd>
        </div>
        {health.status === 'down' ? (
          <div className="component-row__meta-item component-row__meta-item--error">
            <dt>오류</dt>
            <dd>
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
    <li className="component-row">
      <div className="component-row__header">
        <h4 className="component-row__name">{name}</h4>
        <StatusBadge tone={OPTIONAL_STATUS_TONES[health.status]} label={OPTIONAL_STATUS_LABELS[health.status]} />
      </div>
      <dl className="component-row__meta">
        <div className="component-row__meta-item">
          <dt>제공자</dt>
          <dd>{health.provider}</dd>
        </div>
        {health.detail === undefined ? null : (
          <div className="component-row__meta-item">
            <dt>설명</dt>
            <dd>{health.detail}</dd>
          </div>
        )}
      </dl>
    </li>
  );
}
