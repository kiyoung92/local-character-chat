import type { OllamaModelStatus } from '@lcc/shared';

import { StatusBadge } from './StatusBadge';

const KIND_LABELS: Record<OllamaModelStatus['kind'], string> = {
  chat: '채팅',
  embed: '임베딩',
};

// 표 셀 공통 스타일 (행 사이 구분선)
const CELL_CLASS = 'border-t border-border px-2 py-1.5 text-left align-middle';

interface OllamaModelListProps {
  readonly version: string;
  readonly models: readonly OllamaModelStatus[];
}

// Ollama 버전과 models.yaml에 정의된 모델의 설치 여부 목록
export function OllamaModelList({ version, models }: OllamaModelListProps) {
  return (
    <div className="mt-3">
      <p className="mt-0 mb-2">
        <span className="text-muted-foreground">버전</span> {version}
      </p>
      {models.length === 0 ? (
        <p className="m-0 text-muted-foreground">설정된 Ollama 모델이 없습니다.</p>
      ) : (
        <table className="w-full border-collapse text-[0.9375rem]">
          <caption className="sr-only">Ollama 모델 목록</caption>
          <thead>
            <tr>
              <th scope="col" className={`${CELL_CLASS} border-t-0 font-semibold text-muted-foreground`}>모델</th>
              <th scope="col" className={`${CELL_CLASS} border-t-0 font-semibold text-muted-foreground`}>용도</th>
              <th scope="col" className={`${CELL_CLASS} border-t-0 font-semibold text-muted-foreground`}>설치</th>
            </tr>
          </thead>
          <tbody>
            {models.map((model) => (
              <tr key={model.profileId}>
                <th scope="row" className={`${CELL_CLASS} font-normal [overflow-wrap:anywhere]`}>
                  <code>{model.model}</code>
                  {model.isDefault ? <span className="ml-2 inline-block rounded-sm border border-primary px-1.5 text-xs font-semibold text-foreground">기본</span> : null}
                </th>
                <td className={CELL_CLASS}>{KIND_LABELS[model.kind]}</td>
                <td className={CELL_CLASS}>
                  {model.installed ? (
                    <StatusBadge tone="ok" label="설치됨" />
                  ) : (
                    <StatusBadge tone="warn" label="미설치" />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
