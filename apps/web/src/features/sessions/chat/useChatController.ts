import { API_ERROR_CODES, SendMessageRequestSchema, generationIdForMessage } from '@lcc/shared';
import type {
  FinishReason,
  GenerationErrorCode,
  GenerationId,
  GenerationStreamEvent,
  MessageId,
  Session,
  SessionMessage,
} from '@lcc/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { isNotFoundError } from '../../../api/characters';
import { openGenerationStream, sendMessage } from '../../../api/chat';
import { ApiClientError } from '../../../api/client';
import { useModelsQuery } from '../../../api/models';
import { sessionListsQueryKey, sessionMessagesQueryKey, useSessionMessagesQuery } from '../../../api/sessions';
import { pathErrorsFromApi } from '../../../lib/field-errors';
import {
  GENERATION_IN_PROGRESS_MESSAGE,
  RESPONSE_COMPLETE_ANNOUNCEMENT,
  RESPONSE_FAILED_ANNOUNCEMENT,
  SEND_CONFLICT_MESSAGE,
  SEND_FAILED_MESSAGE,
  SESSION_ALREADY_DELETED_STATUS,
  modelNotInstalledSendHint,
} from '../messages';

// 대화 화면의 채팅 상태 기계 (M1 I6b).
//
// 상태:
// - idle: 보낼 수 있다 (빈 입력, 미설치 모델이면 보내기만 막힌다)
// - sending: POST 한 건이 진행 중 (ref로 중복 전송을 막는다, 자동 재시도 없음)
// - generating: 이 탭의 스트림이 진행 중이거나, 목록의 리프가 streaming(다른 탭/새로고침)인 상태. 보내기를 막는다 (D4)
//
// 전송 키 규칙: 작성한 메시지마다 새 Idempotency-Key. 네트워크 오류·5xx(503 포함)이면 내용이 같을 때 키를 다시 쓴다.
// 2xx·4xx 응답 뒤나 내용이 바뀌면 새 키를 만든다.
//
// 스트림: meta마다 본문을 비운다(재연결 안전). token은 이어 붙이고, 종료 이벤트(done/error/cancelled/blocked)를 받으면
// 목록을 다시 읽어 서버에 저장된 내용을 보인다. 목록의 리프가 streaming인데 이 탭의 스트림이 없으면 붙는다(재생은 offset 0부터).
// 스트림 404/네트워크/스키마 오류면 목록을 다시 읽고 다시 붙는다. 한 응답에 두 번 실패하면 더 붙지 않고 안내를 보인다.

const MAX_ATTACH_FAILURES = 2;

export type GenerationTerminal =
  | { readonly kind: 'done'; readonly finishReason: FinishReason }
  | { readonly kind: 'error'; readonly code: GenerationErrorCode }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'blocked' };

interface PendingUserMessage {
  readonly id: MessageId;
  readonly parentId: MessageId | null;
  readonly content: string;
  readonly createdAt: string;
}

// 이 탭이 보고 있는 생성 하나
interface LiveGeneration {
  readonly runId: number;
  readonly generationId: GenerationId;
  readonly assistantMessageId: MessageId;
  // 이 탭에서 보낸 경우의 사용자 메시지 (목록을 다시 읽기 전까지 임시로 보인다)
  readonly pendingUser: PendingUserMessage | null;
  readonly startedHere: boolean;
  readonly modelProfileId: Session['modelProfileId'];
  readonly text: string;
  // meta의 context.excludedCount (meta 전에는 0). D13 안내는 startedHere일 때만 보인다
  readonly excludedCount: number;
  readonly terminal: GenerationTerminal | null;
}

interface ActiveStream {
  readonly runId: number;
  readonly assistantMessageId: MessageId;
  readonly controller: AbortController;
}

interface StoredKey {
  readonly key: string;
  readonly content: string;
}

type StreamOutcome = 'terminal' | 'aborted' | 'lost';

export type SendBlockReason = 'model-not-installed' | 'generating' | 'empty';

// 보안 컨텍스트가 아니어도 동작하도록 crypto.getRandomValues로 128비트 키를 만든다 (형식: 32자리 16진수)
function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// 네트워크 오류와 5xx(503 SERVICE_UNAVAILABLE 포함)는 같은 키로 다시 보낼 수 있다
function isRetryableSendFailure(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) {
    return false;
  }
  return error.kind === 'network' || (error.kind === 'http' && error.status !== undefined && error.status >= 500);
}

function terminalStatus(terminal: GenerationTerminal | null): SessionMessage['status'] {
  if (terminal === null) {
    return 'streaming';
  }
  switch (terminal.kind) {
    case 'done':
      return 'complete';
    case 'error':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'blocked':
      return 'blocked';
  }
}

// 스트림이 보고 있는 응답을 목록 항목 모양으로 만든다 (목록이 아직 streaming이거나 항목이 없을 때만 쓴다)
function liveAssistantMessage(live: LiveGeneration, base: SessionMessage | undefined): SessionMessage {
  const { terminal } = live;
  return {
    id: live.assistantMessageId,
    parentId: base?.parentId ?? live.pendingUser?.id ?? null,
    role: 'assistant',
    content: live.text,
    status: terminalStatus(terminal),
    modelProfileId: base?.modelProfileId ?? live.modelProfileId,
    finishReason: terminal?.kind === 'done' ? terminal.finishReason : null,
    errorCode: terminal?.kind === 'error' ? terminal.code : null,
    createdAt: base?.createdAt ?? live.pendingUser?.createdAt ?? new Date(0).toISOString(),
    editedAt: null,
  };
}

function pendingUserMessage(pending: PendingUserMessage): SessionMessage {
  return {
    id: pending.id,
    parentId: pending.parentId,
    role: 'user',
    content: pending.content,
    status: 'complete',
    modelProfileId: null,
    finishReason: null,
    errorCode: null,
    createdAt: pending.createdAt,
    editedAt: null,
  };
}

// 목록(서버 값)에 이 탭의 스트림 상태를 겹친다. 목록이 streaming이 아니면 서버 값이 이긴다.
function mergeLive(base: readonly SessionMessage[], live: LiveGeneration | null): readonly SessionMessage[] {
  if (live === null) {
    return base;
  }
  const merged = base.map((message) =>
    message.id === live.assistantMessageId && message.status === 'streaming' ? liveAssistantMessage(live, message) : message,
  );
  if (live.pendingUser === null) {
    return merged;
  }
  const { pendingUser } = live;
  const extra = [
    ...(base.some((message) => message.id === pendingUser.id) ? [] : [pendingUserMessage(pendingUser)]),
    ...(base.some((message) => message.id === live.assistantMessageId) ? [] : [liveAssistantMessage(live, undefined)]),
  ];
  return extra.length === 0 ? merged : [...merged, ...extra];
}

export interface UseChatControllerOptions {
  readonly session: Session;
  // 대화가 이미 삭제되었을 때(POST 404) 홈으로 보낸다
  readonly onGone: (message: string) => void;
}

export function useChatController({ session, onGone }: UseChatControllerOptions) {
  const sessionId = session.id;
  const queryClient = useQueryClient();
  const messagesQuery = useSessionMessagesQuery(sessionId);
  const modelsQuery = useModelsQuery();

  const [draft, setDraftState] = useState('');
  const [sending, setSending] = useState(false);
  const [composerError, setComposerError] = useState<string | undefined>(undefined);
  const [live, setLive] = useState<LiveGeneration | null>(null);
  const [announcement, setAnnouncement] = useState('');
  // 붙기를 포기한 응답 (STREAM_LOST_MESSAGE 표시)
  const [streamLostId, setStreamLostId] = useState<MessageId | null>(null);

  const sendingRef = useRef(false);
  const keyRef = useRef<StoredKey | null>(null);
  const activeRef = useRef<ActiveStream | null>(null);
  const runCounterRef = useRef(0);
  // 이 탭에서 종료 이벤트까지 받은 응답 (목록을 다시 읽기 전에 다시 붙지 않는다)
  const finishedRef = useRef(new Set<MessageId>());
  const failuresRef = useRef(new Map<MessageId, number>());
  // 화면이 살아 있는 동안의 신호 (언마운트 뒤에는 전송 결과로 스트림을 열거나 이동하지 않는다)
  const lifetimeRef = useRef<AbortController | null>(null);
  // 409 GENERATION_IN_PROGRESS 안내를 띄운 뒤, 생성이 끝난 것이 확인되면 안내를 지운다
  const clearInProgressOnSettleRef = useRef(false);

  const pages = messagesQuery.data?.pages;
  const newestPage = pages?.[0];
  const leaf = newestPage?.items.at(-1);
  const leafId = leaf?.id;
  const leafStreaming = leaf?.role === 'assistant' && leaf.status === 'streaming';
  const dataUpdatedAt = messagesQuery.dataUpdatedAt;

  const baseItems = pages === undefined ? undefined : [...pages].reverse().flatMap((page) => page.items);
  const items = baseItems === undefined ? undefined : mergeLive(baseItems, live);

  // 이 대화의 모델이 설치되지 않은 것으로 확인됨 (DQ2-A). 알 수 없음(null)·조회 실패는 보낼 수 있다
  const sessionModel = modelsQuery.data?.items.find((item) => item.profileId === session.modelProfileId);
  const modelNotInstalledHint = sessionModel?.installed === false ? modelNotInstalledSendHint(sessionModel.model) : undefined;

  // 응답 생성 중인지 (보내기를 막는다)
  const liveRow = live === null ? undefined : baseItems?.find((message) => message.id === live.assistantMessageId);
  const liveRunning = live !== null && live.terminal === null && (liveRow === undefined || liveRow.status === 'streaming');
  const leafSettledHere = live !== null && live.terminal !== null && leafId === live.assistantMessageId;
  const leafGivenUp = leafId !== undefined && streamLostId === leafId;
  // 붙기를 포기한 응답은 보내기를 막지 않는다 (아직 생성 중이면 서버가 409로 알려 주고 다시 붙는다)
  const generating = !leafGivenUp && (liveRunning || (leafStreaming && !leafSettledHere));
  const streamLost = leafStreaming && leafGivenUp;

  const blockReason: SendBlockReason | undefined =
    modelNotInstalledHint !== undefined ? 'model-not-installed' : generating ? 'generating' : draft.trim() === '' ? 'empty' : undefined;

  // D4 안내(다른 창에서 생성 중)는 생성이 끝났거나 확인할 수 없게 되면 지운다
  const clearInProgressError = (): void => {
    clearInProgressOnSettleRef.current = false;
    setComposerError((current) => (current === GENERATION_IN_PROGRESS_MESSAGE ? undefined : current));
  };

  const refreshMessages = (): Promise<void> => queryClient.invalidateQueries({ queryKey: sessionMessagesQueryKey(sessionId) });

  // 진행 이벤트(meta/token)를 상태에 반영한다. 종료 이벤트면 종료 정보를 돌려준다
  const applyStreamEvent = (event: GenerationStreamEvent, runId: number, startedHere: boolean): GenerationTerminal | null => {
    switch (event.event) {
      case 'meta': {
        const { data } = event;
        setLive((prev) => {
          const previous = prev?.assistantMessageId === data.assistantMessageId ? prev : null;
          const here = startedHere || previous?.startedHere === true;
          return {
            runId,
            generationId: data.generationId,
            assistantMessageId: data.assistantMessageId,
            pendingUser: previous?.pendingUser ?? null,
            startedHere: here,
            modelProfileId: data.modelProfileId,
            // 재연결하면 offset 0부터 다시 오므로 본문을 비운다
            text: '',
            excludedCount: data.context.excludedCount,
            terminal: null,
          };
        });
        return null;
      }
      case 'token': {
        const { text } = event.data;
        setLive((prev) => (prev?.runId === runId ? { ...prev, text: prev.text + text } : prev));
        return null;
      }
      case 'done':
        return { kind: 'done', finishReason: event.data.finishReason };
      case 'error':
        return { kind: 'error', code: event.data.code };
      case 'cancelled':
        return { kind: 'cancelled' };
      case 'blocked':
        return { kind: 'blocked' };
    }
  };

  // 스트림 하나를 끝까지 읽는다. 상태 변경은 모두 첫 await 뒤에 일어난다.
  const runStream = async (assistantMessageId: MessageId, startedHere: boolean): Promise<void> => {
    runCounterRef.current += 1;
    const runId = runCounterRef.current;
    const controller = new AbortController();
    activeRef.current = { runId, assistantMessageId, controller };
    // ref는 비동기 경계마다 바뀔 수 있으므로 항상 함수로 다시 읽는다
    const isCurrentRun = (): boolean => activeRef.current?.runId === runId;
    let outcome: StreamOutcome = 'lost';
    // 같은 문구를 다시 알릴 수 있도록 새 스트림마다 알림 영역을 비운다 (종료 알림은 다른 렌더에서 채워진다)
    setAnnouncement('');

    try {
      for await (const event of openGenerationStream(generationIdForMessage(assistantMessageId), controller.signal)) {
        if (!isCurrentRun()) {
          outcome = 'aborted';
          break;
        }
        const terminal = applyStreamEvent(event, runId, startedHere);
        if (terminal !== null) {
          finishedRef.current.add(assistantMessageId);
          setLive((prev) => (prev?.runId === runId ? { ...prev, terminal } : prev));
          setAnnouncement(terminal.kind === 'done' ? RESPONSE_COMPLETE_ANNOUNCEMENT : RESPONSE_FAILED_ANNOUNCEMENT);
          clearInProgressError();
          outcome = 'terminal';
          break;
        }
      }
    } catch {
      if (controller.signal.aborted) {
        outcome = 'aborted';
      }
    } finally {
      if (isCurrentRun()) {
        activeRef.current = null;
      }
    }

    if (outcome === 'aborted') {
      return;
    }
    if (outcome === 'lost') {
      // 404(퇴거)·끊김·스키마 오류·종료 이벤트 없는 끝: 목록을 다시 읽는다. 아직 streaming이면 다시 붙는다 (최대 2번 실패)
      const failures = (failuresRef.current.get(assistantMessageId) ?? 0) + 1;
      failuresRef.current.set(assistantMessageId, failures);
      if (failures >= MAX_ATTACH_FAILURES) {
        setStreamLostId(assistantMessageId);
        clearInProgressError();
      }
    }
    void queryClient.invalidateQueries({ queryKey: sessionListsQueryKey });
    await refreshMessages();
  };

  // 언마운트(또는 StrictMode의 재마운트)에서 진행 중인 스트림 읽기만 멈춘다 (서버의 생성은 계속된다, AC15)
  useEffect(() => {
    const active = activeRef;
    const lifetime = new AbortController();
    lifetimeRef.current = lifetime;
    return () => {
      lifetime.abort();
      active.current?.controller.abort();
      active.current = null;
    };
  }, []);

  // 목록의 리프가 streaming인데 이 탭의 스트림이 없으면 붙는다 (새로고침·다른 탭·409 뒤).
  // 목록을 다시 읽을 때마다(dataUpdatedAt) 다시 확인한다.
  const attachIfNeeded = useEffectEvent(() => {
    // 409 뒤에 다시 읽은 목록에 생성 중인 리프가 없으면 D4 안내를 지운다
    if (clearInProgressOnSettleRef.current && !leafStreaming && activeRef.current === null) {
      clearInProgressError();
    }
    if (leafId === undefined || !leafStreaming || activeRef.current !== null || finishedRef.current.has(leafId)) {
      return;
    }
    if ((failuresRef.current.get(leafId) ?? 0) >= MAX_ATTACH_FAILURES) {
      return;
    }
    void runStream(leafId, false);
  });
  useEffect(() => {
    attachIfNeeded();
  }, [leafId, leafStreaming, dataUpdatedAt]);

  const setDraft = (value: string): void => {
    setDraftState(value);
    setComposerError(undefined);
  };

  const handleSendError = (error: unknown): void => {
    if (isNotFoundError(error)) {
      onGone(SESSION_ALREADY_DELETED_STATUS);
      return;
    }
    if (!(error instanceof ApiClientError) || error.kind !== 'http') {
      setComposerError(SEND_FAILED_MESSAGE);
      return;
    }
    const code = error.apiError?.error.code;
    const serverMessage = error.apiError?.error.message;
    if (error.status === 409) {
      if (code === API_ERROR_CODES.GENERATION_IN_PROGRESS) {
        setComposerError(GENERATION_IN_PROGRESS_MESSAGE);
        clearInProgressOnSettleRef.current = true;
        // 붙기를 포기했던 응답이라도 서버가 아직 생성 중이라고 하므로 다시 붙을 수 있게 한다
        failuresRef.current.clear();
        setStreamLostId(null);
      } else {
        setComposerError(serverMessage ?? SEND_CONFLICT_MESSAGE);
      }
      // 다른 곳에서 바뀐 목록을 다시 읽는다 (생성 중인 리프가 있으면 붙는다)
      void refreshMessages();
      return;
    }
    if (error.status === 422) {
      setComposerError(serverMessage ?? SEND_FAILED_MESSAGE);
      return;
    }
    if (error.status === 400) {
      setComposerError(pathErrorsFromApi(error)?.get('content') ?? SEND_FAILED_MESSAGE);
      return;
    }
    setComposerError(SEND_FAILED_MESSAGE);
  };

  // 보내기. 받아들여졌으면(2xx) true
  const send = async (): Promise<boolean> => {
    if (sendingRef.current || blockReason !== undefined) {
      return false;
    }
    const content = draft;
    const parsed = SendMessageRequestSchema.safeParse({ content });
    if (!parsed.success) {
      setComposerError(parsed.error.issues[0]?.message ?? SEND_FAILED_MESSAGE);
      return false;
    }
    const stored = keyRef.current;
    const key = stored !== null && stored.content === content ? stored.key : newIdempotencyKey();
    keyRef.current = { key, content };
    sendingRef.current = true;
    setSending(true);
    setComposerError(undefined);
    clearInProgressOnSettleRef.current = false;
    const parentId = leafId ?? null;
    const lifetime = lifetimeRef.current?.signal;

    try {
      const response = await sendMessage(sessionId, parsed.data.content, key, lifetime);
      if (lifetime?.aborted === true) {
        return false;
      }
      keyRef.current = null;
      // 보내는 동안 바뀐 입력은 지우지 않는다
      setDraftState((current) => (current === content ? '' : current));
      setAnnouncement('');
      setStreamLostId(null);
      const pendingUser: PendingUserMessage = { id: response.userMessageId, parentId, content, createdAt: new Date().toISOString() };
      // 응답이 오기 전에 목록 갱신으로 이미 이 응답에 붙었을 수 있다: 그 스트림의 runId와 받은 본문·종료 상태를 유지한다
      const attached = activeRef.current?.assistantMessageId === response.assistantMessageId ? activeRef.current : null;
      if (attached === null) {
        runCounterRef.current += 1;
      }
      const runId = attached?.runId ?? runCounterRef.current;
      setLive((prev) => {
        if (prev?.assistantMessageId === response.assistantMessageId) {
          return { ...prev, pendingUser, startedHere: true };
        }
        return {
          runId,
          generationId: response.generationId,
          assistantMessageId: response.assistantMessageId,
          pendingUser,
          startedHere: true,
          modelProfileId: session.modelProfileId,
          text: '',
          excludedCount: 0,
          terminal: null,
        };
      });
      if (activeRef.current === null && !finishedRef.current.has(response.assistantMessageId)) {
        void runStream(response.assistantMessageId, true);
      }
      void refreshMessages();
      void queryClient.invalidateQueries({ queryKey: sessionListsQueryKey });
      return true;
    } catch (error) {
      if (lifetime?.aborted === true) {
        return false;
      }
      if (!isRetryableSendFailure(error)) {
        keyRef.current = null;
      }
      handleSendError(error);
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const modelNameFor = (modelProfileId: SessionMessage['modelProfileId']): string | null =>
    modelsQuery.data?.items.find((item) => item.profileId === modelProfileId)?.model ?? null;

  return {
    messagesQuery,
    items,
    draft,
    setDraft,
    send,
    sending,
    generating,
    blockReason,
    modelNotInstalledHint,
    composerError,
    announcement,
    streamLost,
    // D13 안내를 붙일 응답 (이 탭에서 보낸 응답이고 meta의 excludedCount > 0일 때만)
    noticeMessageId: live !== null && live.startedHere && live.excludedCount > 0 ? live.assistantMessageId : null,
    modelNameFor,
  };
}
