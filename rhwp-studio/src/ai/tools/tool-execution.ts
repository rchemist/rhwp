/**
 * 도구 실행의 공용 부분 — 대화(`ChatController`)와 embed `agent-tools-v1` 이 함께 쓴다.
 *
 * 제안을 어떻게 승인받는지만 호출자마다 다르다. 오류를 모델이 읽을 말로 바꾸는 일과 적용 결과의
 * 모양은 여기 한 곳에 둔다.
 */
import { StudioCommandError } from '../../core/command-error.ts';
import type { AiToolCall } from '../provider/types.ts';
import { listAllowedCommands, selectText, type CommandHost } from './command-tools.ts';
import { wrapDocumentContent } from './untrusted.ts';
import { WriteRefused, type WriteProposal } from './write-tools.ts';

export const NO_DOCUMENT_MESSAGE = 'No document is open.';

/** 도구가 실패한 까닭: 거절(모델이 고칠 수 있음) · 문서 없음 · 그 밖의 오류. */
export type ToolFailure = 'refused' | 'released' | 'failed';

export type ToolOutcome =
  | { ok: true; content: string }
  | { ok: false; content: string; failure: ToolFailure };

/** 문서 해제·편집 모드 차단 — 플러그인 호스트가 `DOCUMENT_RELEASED` 로 던진다. */
export function isDocumentReleased(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'DOCUMENT_RELEASED';
}

/** 문서를 바꾸지 않는 명령 통로 도구(`list_commands`·`select_text`). */
export function runDirectCommandTool(host: CommandHost, call: AiToolCall, boundaryId: string): ToolOutcome {
  try {
    const value = call.name === 'list_commands' ? listAllowedCommands(host) : selectText(host, call);
    return { ok: true, content: wrapDocumentContent(value, boundaryId) };
  } catch (error) {
    if (error instanceof WriteRefused) return { ok: false, content: error.message, failure: 'refused' };
    if (isDocumentReleased(error)) return { ok: false, content: NO_DOCUMENT_MESSAGE, failure: 'released' };
    console.error('[AI] 명령 도구 실패', call.name, error);
    return { ok: false, content: 'The command tool failed.', failure: 'failed' };
  }
}

/** 제안을 만들다 난 오류. */
export function prepareFailure(toolName: string, error: unknown): { message: string; failure: ToolFailure } {
  if (error instanceof WriteRefused) return { message: error.message, failure: 'refused' };
  if (isDocumentReleased(error)) return { message: NO_DOCUMENT_MESSAGE, failure: 'released' };
  console.error('[AI] 변경 제안 실패', toolName, error);
  return { message: 'Failed to prepare the change.', failure: 'failed' };
}

/** 제안을 적용한다. 던지지 않는다. */
export async function applyProposal(
  proposal: WriteProposal,
  toolName: string,
): Promise<{ ok: true } | { ok: false; message: string; failure: ToolFailure }> {
  try {
    await proposal.apply();
    return { ok: true };
  } catch (error) {
    // 명령 경계는 롤백·화면 복구를 비동기로 확인한다. 보고가 끝나기 전에
    // 다음 도구를 실행하면 복구 중인 세션이 같은 실패로 후속 편집까지 거절한다.
    if (error instanceof StudioCommandError) await error.report;
    // 편집 엔진이 지원하지 않는 경우(예: 개체가 든 문단의 하이퍼링크)는 엔진 사유를 그대로 전한다 —
    // 모델이 다른 방법을 고르고, 사용자는 카드에서 이유를 본다. 엔진 사유에는 키가 없다.
    const cause = error instanceof StudioCommandError ? error.cause : error;
    const engineReason = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
    const message = error instanceof WriteRefused ? error.message
      : isDocumentReleased(error) ? 'Editing is not allowed right now (the document may be closed or in a mode that blocks editing).'
        : engineReason ? `Failed to apply the change: ${engineReason.slice(0, 300)}` : 'Failed to apply the change.';
    if (!(error instanceof WriteRefused)) console.error('[AI] 변경 적용 실패', toolName, error);
    return { ok: false, message, failure: error instanceof WriteRefused ? 'refused' : 'failed' };
  }
}

/** 쓰기 결과 — 모델이 읽는다. 문서에서 온 글은 경계로 감싼다. `apply` 뒤에 부른다. */
export function proposalContent(
  proposal: WriteProposal,
  boundaryId: string,
  applied: boolean,
  layoutWarnings: readonly unknown[] = [],
): string {
  return wrapDocumentContent({
    applied,
    location: proposal.location,
    newText: proposal.inserted,
    ...(proposal.note ? { note: proposal.note } : {}),
    ...(layoutWarnings.length ? { layoutWarnings } : {}),
  }, boundaryId);
}
