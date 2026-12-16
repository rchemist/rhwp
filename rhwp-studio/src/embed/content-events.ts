import type { EventBus } from '../core/event-bus';

/**
 * 콘텐츠 변경 이벤트(`content-change-events-v1`) — 사람 편집을 포함한 변경 알림.
 *
 * v1 `documentChanged` 는 에이전트 apply/revert 만 다루는 strict 계약(exactKeys +
 * reason 열거)이라 사람 편집 reason 을 얹으면 기존 호스트가 깨진다. 그래서 세대는
 * 그대로 두고 capability 로만 넓힌다: 이 이벤트는 studio 안의 모든 문서 변경 경로
 * (InputHandler 편집·되돌리기/다시 실행·대화상자 적용·에이전트)와 저장 상태 초기화를
 * 같은 모양으로 알린다.
 *
 * - 실제 값(documentEpoch·changeSeq·dirty)은 발화 시점에 snapshot 으로 새로 읽는다 —
 *   이벤트 하나로 마지막 상태를 정확히 실어 보내기 위함이다.
 * - 250ms 스로틀 디바운스: 첫 변경에서 타이머가 시작되고, 창 안에 몰린 변경은 마지막
 *   사유 하나로 합쳐진다. 타이핑이 이어져도 첫 변경 뒤 250ms 안에는 반드시 한 번 온다
 *   (호스트 더티 표시가 그 안에 따라 붙어야 하므로 trailing-only 디바운스를 쓰지 않는다).
 */

export type RhwpContentChangedReasonV1 = 'user-edit' | 'agent-edit' | 'host-save' | 'document-load';

export interface RhwpContentChangedEventV1 {
  schemaVersion: 1;
  reason: RhwpContentChangedReasonV1;
  documentEpoch: number;
  changeSeq: number;
  dirty: boolean;
}

/** 발화 시점에 호스트에게 실어 보낼 현재 값. */
export interface ContentChangeSnapshot {
  documentEpoch: number;
  changeSeq: number;
  dirty: boolean;
}

export interface ContentChangeEventsDeps {
  /** documentAgent 버전과 dirty 상태를 싸게 읽는다(내보내기·해시 계산이 들어가면 안 된다). */
  snapshot: () => ContentChangeSnapshot;
}

export const CONTENT_CHANGE_DEBOUNCE_MS = 250;
export const AGENT_EDIT_APPLIED_EVENT = 'agent-edit-applied';

function isAgentReason(reason: unknown): boolean {
  return typeof reason === 'string' && reason.includes('agent');
}

export function subscribeContentChangeEvents(
  bus: Pick<EventBus, 'on'>,
  deps: ContentChangeEventsDeps,
  listener: (event: RhwpContentChangedEventV1) => void,
  debounceMs: number = CONTENT_CHANGE_DEBOUNCE_MS,
): () => void {
  let pendingReason: RhwpContentChangedReasonV1 | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    const reason = pendingReason;
    pendingReason = null;
    if (reason === null) return;
    const snapshot = deps.snapshot();
    listener({
      schemaVersion: 1,
      reason,
      documentEpoch: snapshot.documentEpoch,
      changeSeq: snapshot.changeSeq,
      dirty: snapshot.dirty,
    });
  };

  const schedule = () => {
    if (timer !== null) return; // 창이 열려 있으면 사유만 갱신한다(스로틀)
    timer = setTimeout(flush, debounceMs);
  };

  const onMutation = (reason: unknown) => {
    // 'document-agent'·'input-handler-*' 등 — agent 문자를 포함하면 에이전트 편집이다.
    pendingReason = isAgentReason(reason) ? 'agent-edit' : 'user-edit';
    schedule();
  };
  const onDirtyChanged = (payload: unknown) => {
    const change = payload as { dirty?: unknown; reason?: unknown } | null;
    if (!change || typeof change.dirty !== 'boolean') return;
    if (!change.dirty) {
      // 저장 상태 초기화. host-save·document-initialized 만 호스트 계약 사유고,
      // 그 외 정리 사유는 직전 변경 사유를 유지한다.
      if (change.reason === 'host-save') pendingReason = 'host-save';
      else if (change.reason === 'document-initialized') pendingReason = 'document-load';
      else if (pendingReason === null) pendingReason = 'user-edit';
    } else if (!isAgentReason(change.reason)) {
      pendingReason = 'user-edit';
    } else {
      pendingReason = 'agent-edit';
    }
    schedule();
  };

  // embed `agent-tools-v1` 이 적용을 끝낸 직후 알린다. 편집 경로의 사유는 사람 편집과 같아
  // 구별되지 않으므로, 열린 창의 사유를 agent-edit 로 확정하고 바로 내보낸다 — 뒤이은 사람
  // 편집이 같은 창에 섞이지 않는다. 문서가 바뀌지 않았으면(대기 중 알림 없음) 아무 일도 없다.
  const onAgentApplied = () => {
    if (pendingReason === null) return;
    pendingReason = 'agent-edit';
    if (timer !== null) clearTimeout(timer);
    flush();
  };

  const offMutated = bus.on('document-mutated', onMutation);
  const offAgentApplied = bus.on(AGENT_EDIT_APPLIED_EVENT, onAgentApplied);
  const offChanged = bus.on('document-changed', onMutation);
  const offDirty = bus.on('document-dirty-changed', onDirtyChanged);
  return () => {
    offMutated();
    offAgentApplied();
    offChanged();
    offDirty();
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingReason = null;
  };
}
