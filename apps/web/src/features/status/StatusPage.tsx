import { useHealthQuery } from '../../api/health';
import { ApiClientError } from '../../api/client';
import { Button } from '../../components/ui/button';
import { ComponentStatusRow, OptionalComponentRow } from './ComponentStatusRow';
import { OllamaModelList } from './OllamaModelList';
import { StatusBadge } from './StatusBadge';
import { OVERALL_STATUS_LABELS, OVERALL_STATUS_TONES, formatTime } from './labels';

interface ErrorCopy {
  readonly title: string;
  readonly description: string;
}

// 오류 종류별 안내 문구. 프록시가 API에 닿지 못하면 ApiError가 아닌 본문으로 응답하므로 연결 실패로 본다.
function describeError(error: Error): ErrorCopy {
  if (!(error instanceof ApiClientError)) {
    return { title: '알 수 없는 오류가 발생했습니다', description: '잠시 후 다시 시도해 주세요.' };
  }
  switch (error.kind) {
    case 'network':
      return {
        title: 'API에 연결할 수 없습니다',
        description: 'API 서버가 실행 중인지 확인해 주세요. 10초마다 자동으로 다시 확인합니다.',
      };
    case 'http':
      if (error.apiError === undefined) {
        return {
          title: 'API에 연결할 수 없습니다',
          description: `HTTP ${String(error.status ?? 0)} 응답을 받았습니다. API 서버가 실행 중인지 확인해 주세요. 10초마다 자동으로 다시 확인합니다.`,
        };
      }
      return {
        title: '서버 오류가 발생했습니다',
        description: `HTTP ${String(error.status ?? 0)} · ${error.apiError.error.code}: ${error.apiError.error.message}`,
      };
    case 'schema':
      return {
        title: '응답 형식이 올바르지 않습니다',
        description: 'API 응답이 예상한 형식과 다릅니다. 웹과 API 버전이 맞는지 확인해 주세요.',
      };
  }
}

export function StatusPage() {
  const { data, error, isPending, isFetching, refetch, errorUpdatedAt } = useHealthQuery();

  const handleRefresh = () => {
    void refetch();
  };

  const errorCopy = error === null ? undefined : describeError(error);
  // 최근 요청이 실패했지만 이전에 성공한 응답을 보여주는 중이면 오래된 데이터로 표시한다
  const isStale = errorCopy !== undefined && data !== undefined;

  return (
    // data-stale: 오래된 응답 표시 훅. 하위 배지/행은 group-data-[stale=true]로 테두리를 점선으로 바꾼다.
    <section className="group" data-stale={isStale ? 'true' : 'false'} aria-labelledby="status-page-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="status-page-title" className="m-0 text-2xl font-bold">
          시스템 상태
        </h2>
        <Button onClick={handleRefresh} disabled={isFetching} aria-busy={isFetching}>
          {isFetching ? '확인 중…' : '새로고침'}
        </Button>
      </div>

      <div className="mt-4 mb-6">
        {/* 전체 상태 변화만 스크린 리더에 알린다 (확인 시각은 10초마다 바뀌므로 제외) */}
        <div aria-live="polite">
          {data === undefined ? (
            isPending && errorCopy === undefined ? (
              <p className="mt-2 mb-0 text-muted-foreground">상태를 확인하는 중…</p>
            ) : null
          ) : (
            <p data-slot="overall" className="m-0 flex flex-wrap items-center gap-x-3 gap-y-2 text-lg">
              <span className="font-semibold">전체 상태</span>
              <StatusBadge tone={OVERALL_STATUS_TONES[data.status]} label={OVERALL_STATUS_LABELS[data.status]} />
              {isStale ? <span
                  data-slot="stale-tag"
                  className="inline-flex whitespace-nowrap rounded-full border border-dashed border-current bg-status-neutral-bg px-2.5 py-0.5 text-sm font-semibold text-status-neutral-fg"
                >이전 응답 (오래됨)</span> : null}
            </p>
          )}
        </div>
        {errorCopy === undefined ? null : (
          <div
            className="mt-3 rounded-lg border border-status-down-fg bg-status-down-bg px-4 py-3 text-status-down-fg"
            role="alert"
          >
            <p className="m-0 font-bold">{errorCopy.title}</p>
            <p className="mt-1 mb-0">{errorCopy.description}</p>
            <p className="mt-1 mb-0">마지막 시도: {formatTime(new Date(errorUpdatedAt))}</p>
            {data === undefined ? null : <p className="mt-1 mb-0">아래는 마지막으로 성공한 응답입니다.</p>}
          </div>
        )}
        {data === undefined ? null : (
          <p className="mt-2 mb-0 text-muted-foreground">
            마지막 확인: <time dateTime={data.checkedAt}>{formatTime(new Date(data.checkedAt))}</time>
          </p>
        )}
      </div>

      {data === undefined ? null : (
        <>
          <h3 className="mt-6 mb-3 text-lg font-semibold">필수 구성 요소</h3>
          <ul className="m-0 grid list-none gap-3 p-0">
            <ComponentStatusRow name="PostgreSQL" health={data.components.postgres} />
            <ComponentStatusRow name="Kafka" health={data.components.kafka} />
            <ComponentStatusRow name="Ollama" health={data.components.ollama}>
              {data.components.ollama.status === 'up' ? (
                <OllamaModelList
                  version={data.components.ollama.version}
                  models={data.components.ollama.models}
                />
              ) : null}
            </ComponentStatusRow>
          </ul>

          <h3 className="mt-6 mb-3 text-lg font-semibold">선택 기능</h3>
          <ul className="m-0 grid list-none gap-3 p-0">
            <OptionalComponentRow name="리랭커" health={data.components.reranker} />
            <OptionalComponentRow name="이미지 생성기" health={data.components.imageGenerator} />
          </ul>
        </>
      )}
    </section>
  );
}
