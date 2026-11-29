import type { OllamaModelStatus } from '@lcc/shared';

import { StatusBadge } from './StatusBadge';

const KIND_LABELS: Record<OllamaModelStatus['kind'], string> = {
  chat: '채팅',
  embed: '임베딩',
};

interface OllamaModelListProps {
  readonly version: string;
  readonly models: readonly OllamaModelStatus[];
}

// Ollama 버전과 models.yaml에 정의된 모델의 설치 여부 목록
export function OllamaModelList({ version, models }: OllamaModelListProps) {
  return (
    <div className="ollama">
      <p className="ollama__version">
        <span className="ollama__version-label">버전</span> {version}
      </p>
      {models.length === 0 ? (
        <p className="ollama__empty">설정된 Ollama 모델이 없습니다.</p>
      ) : (
        <table className="ollama__table">
          <caption className="visually-hidden">Ollama 모델 목록</caption>
          <thead>
            <tr>
              <th scope="col">모델</th>
              <th scope="col">용도</th>
              <th scope="col">설치</th>
            </tr>
          </thead>
          <tbody>
            {models.map((model) => (
              <tr key={model.profileId}>
                <th scope="row" className="ollama__model">
                  <code>{model.model}</code>
                  {model.isDefault ? <span className="ollama__default">기본</span> : null}
                </th>
                <td>{KIND_LABELS[model.kind]}</td>
                <td>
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
