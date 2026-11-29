import { useBlocker } from '@tanstack/react-router';
import type { RefObject } from 'react';

import { ConfirmDialog } from '../../../components/ConfirmDialog';

interface UnsavedChangesGuardProps {
  readonly dirty: boolean;
  // true면 막지 않는다 (저장/삭제 성공 뒤 이동 직전에 설정한다)
  readonly allowNavigationRef: RefObject<boolean>;
}

// 저장하지 않은 변경이 있을 때 앱 안 이동은 확인 대화상자로, 새로고침/탭 닫기는 브라우저 beforeunload 경고로 막는다
export function UnsavedChangesGuard({ dirty, allowNavigationRef }: UnsavedChangesGuardProps) {
  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !allowNavigationRef.current,
    enableBeforeUnload: () => dirty && !allowNavigationRef.current,
    withResolver: true,
  });

  return (
    <ConfirmDialog
      open={blocker.status === 'blocked'}
      title="저장하지 않은 변경 사항"
      description={<p className="m-0">저장하지 않은 변경 사항이 있습니다. 이 페이지를 나가면 입력한 내용이 사라집니다.</p>}
      confirmLabel="나가기"
      cancelLabel="계속 편집"
      onConfirm={() => {
        blocker.proceed?.();
      }}
      onClose={() => {
        blocker.reset?.();
      }}
    />
  );
}
