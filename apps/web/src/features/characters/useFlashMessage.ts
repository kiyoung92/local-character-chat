import { useRouter, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

export interface FlashMessage {
  // 보여줄 문구 (없으면 빈 문자열)
  readonly message: string;
  // 이 문구를 받은 히스토리 항목의 키 (문구가 없으면 null). 도착 시 포커스 이동 등의 effect 의존성으로 쓴다.
  readonly key: string | null;
  // 다음 동작을 시작할 때 문구를 지운다
  readonly dismiss: () => void;
}

interface ShownFlash {
  readonly message: string;
  readonly key: string;
}

// 이전 화면이 navigate({ state: { flash } })로 넘긴 일회성 상태 문구를 읽는다 (router.ts의 HistoryState 확장).
// 문구는 한 번 받으면 컴포넌트 상태로 옮기고 히스토리 상태에서는 지운다.
// 그래야 다른 화면에 갔다가 뒤로 돌아와도 같은 문구와 포커스 이동이 반복되지 않는다.
export function useFlashMessage(): FlashMessage {
  const router = useRouter();
  // 이동이 끝나 화면에 반영된 위치를 읽는다. 이동 중(대기 중)인 새 위치를 읽으면
  // 떠나는 화면이 도착 화면의 문구를 먼저 받아 지워 버린다.
  const location = useRouterState({ select: (state) => state.resolvedLocation });
  const flash = location?.state.flash;
  const entryKey = location === undefined ? null : (location.state.__TSR_key ?? location.state.key ?? location.href);
  const [shown, setShown] = useState<ShownFlash | null>(null);
  const hasIncoming = flash !== undefined && flash !== '' && entryKey !== null;

  // 새 문구가 도착하면 렌더 중에 상태로 옮긴다 (히스토리에서 지운 뒤에도 계속 보이도록)
  if (hasIncoming && shown?.key !== entryKey) {
    setShown({ message: flash, key: entryKey });
  }

  // 받은 문구는 현재 히스토리 항목에서 지운다 (TanStack이 쓰는 다른 상태 키는 그대로 둔다)
  useEffect(() => {
    if (!hasIncoming || location === undefined) {
      return;
    }
    router.history.replace(location.href, { ...location.state, flash: undefined }, { ignoreBlocker: true });
  }, [hasIncoming, router, location]);

  return {
    message: shown === null ? '' : shown.message,
    key: shown === null ? null : shown.key,
    dismiss: () => {
      setShown(null);
    },
  };
}
