import { Button } from '../../components/ui/button';
import { CHARACTER_LOAD_FAILED_MESSAGE, RETRY_LABEL } from './messages';

interface CharacterLoadErrorProps {
  readonly retrying: boolean;
  readonly onRetry: () => void;
}

// 상세/편집 화면의 캐릭터 조회 실패 (404 제외)
export function CharacterLoadError({ retrying, onRetry }: CharacterLoadErrorProps) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-lg border border-status-down-fg bg-status-down-bg px-4 py-3 text-status-down-fg"
    >
      <p className="m-0 font-bold">{CHARACTER_LOAD_FAILED_MESSAGE}</p>
      <Button
        variant="outline"
        className="aria-disabled:cursor-progress aria-disabled:opacity-75"
        onClick={() => {
          if (!retrying) {
            onRetry();
          }
        }}
        aria-disabled={retrying ? true : undefined}
        aria-busy={retrying}
      >
        {RETRY_LABEL}
      </Button>
    </div>
  );
}
