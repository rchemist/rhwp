import { PASSWORD_SAVE_CAPABILITY } from '../../../npm/editor/password-save-contract.js';

export const EMBED_PROTOCOL_VERSION = 1 as const;
export const EMBED_CAPABILITIES = [
  'transferable-array-buffer',
  'hml-export',
  'renderer-diagnostics-v1',
  'font-decision-trace-v1',
  'notify-saved-v1',
  // 아래 넷은 브리지 확장(P4). 프로토콜 세대는 1 을 유지하고 capability 로만 넓힌다 —
  // 구버전 studio 에 붙은 신버전 SDK 는 기능만 비활성되고 기존 임베드는 그대로 돈다.
  'automation-v1',
  'plugin-loader-v1',
  'hwpctrl-v1',
  'chrome-v1',
  'document-state-v1',
  'selection-context-v1',
  'document-agent-command-v1',
  'target-navigation-v1',
  'document-change-events-v1',
  'field-focus-events-v1',
  'command-error-v1',
  // 호스트 통합 확장(맥 작업대). 프로토콜 세대는 1 을 유지하고 capability 로만 넓힌다 —
  // 구버전 studio 에 붙은 신버전 SDK 는 기능만 비활성되고 기존 임베드는 그대로 돈다.
  // content-change-events-v1: 사람 편집을 포함한 변경 알림(디바운스 ≤250ms).
  // host-shortcut-v1: 호스트가 수명주기 단축키를 대신 받는다(connect.hostShortcuts 로 선언).
  'content-change-events-v1',
  'host-shortcut-v1',
  // format-state-v1: 캐럿 자리 서식 상태 조회와 변경 알림(맥 작업대 서식 막대 표시용).
  'format-state-v1',
  // page-nav-v1: 쪽 이동 요청과 보이는 쪽 변경 알림(맥 작업대 쪽 목록용).
  'page-nav-v1',
  // agent-tools-v1: 내장 AI 도구(읽기·쓰기·명령)를 호스트가 목록으로 받아 실행한다(MCP 서버용).
  // RHWP_WITHOUT_AGENT_TOOLS=1 빌드는 처리기가 없어 알리지 않는다(AI 도우미 포함 여부와 무관).
  'agent-tools-v1',
  PASSWORD_SAVE_CAPABILITY,
] as const;

export interface EmbedConnectAttempt {
  type: 'rhwp-connect';
  version: number;
  sessionId: string;
  capabilities?: unknown;
  /** trusted-app 모드: SDK 가 생성해 fragment+connect 메시지로 실어 온 nonce */
  nonce?: unknown;
  /** host-shortcut-v1: 호스트가 대신 받을 커맨드 아이디 목록(모양 검사는 runtime 이 한다) */
  hostShortcuts?: unknown;
}

export interface EmbedConnectMessage {
  type: 'rhwp-connect';
  version: typeof EMBED_PROTOCOL_VERSION;
  sessionId: string;
  capabilities: readonly string[];
  nonce?: string;
  /** host-shortcut-v1: 호스트가 대신 받을 커맨드 아이디(allowlist 이후). */
  hostShortcuts?: readonly string[];
}

/** `rhwp-connected` — handshake 수락. connect 에 실려 온 nonce 는 되돌려 보낸다. */
export interface EmbedConnectAccepted {
  type: 'rhwp-connected';
  version: typeof EMBED_PROTOCOL_VERSION;
  sessionId: string;
  capabilities: readonly string[];
  nonce?: string;
}

export interface EmbedRequestEnvelope {
  type: 'rhwp-request';
  version: typeof EMBED_PROTOCOL_VERSION;
  sessionId: string;
  id: number;
  method: string;
  params?: unknown;
}

export interface EmbedRequestAttempt {
  type: 'rhwp-request';
  version?: unknown;
  sessionId: string;
  id: number;
  method?: unknown;
  params?: unknown;
}

export interface EmbedResponseEnvelope {
  type: 'rhwp-response';
  version: typeof EMBED_PROTOCOL_VERSION;
  sessionId: string;
  id: number;
  result?: unknown;
  error?: EmbedProtocolError;
}

export interface EmbedProtocolError {
  code: string;
  message: string;
  supportedVersions?: number[];
  recovered?: boolean;
  commandError?: import('../core/command-error').CommandErrorV1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isConnectMessage(value: unknown): value is EmbedConnectMessage {
  return isConnectAttempt(value)
    && value.version === EMBED_PROTOCOL_VERSION
    && Array.isArray(value.capabilities)
    && value.capabilities.includes('transferable-array-buffer');
}

export function isConnectAttempt(value: unknown): value is EmbedConnectAttempt {
  return isRecord(value)
    && value.type === 'rhwp-connect'
    && Number.isSafeInteger(value.version)
    && typeof value.sessionId === 'string'
    && value.sessionId.length > 0;
}

export function isRequestEnvelope(
  value: unknown,
  sessionId: string,
): value is EmbedRequestEnvelope {
  return isRequestAttempt(value, sessionId)
    && value.version === EMBED_PROTOCOL_VERSION
    && typeof value.method === 'string'
    && value.method.length > 0;
}

export function isRequestAttempt(
  value: unknown,
  sessionId: string,
): value is EmbedRequestAttempt {
  return isRecord(value)
    && value.type === 'rhwp-request'
    && value.sessionId === sessionId
    && Number.isSafeInteger(value.id);
}

export function isUsableParentOrigin(origin: string): boolean {
  if (!origin || origin === 'null') return false;
  try {
    const protocol = new URL(origin).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * trusted-app 임베드 nonce 를 URL fragment 에 실을 때 쓰는 마커. SDK transport.js 의
 * TRUSTED_NONCE_PARAM 과 같은 값이다.
 */
export const TRUSTED_NONCE_PARAM = 'rhwp-trusted';

/** trusted-app 임베드에서 기대하는 nonce (SDK 가 iframe URL fragment 로 실어 온 값). */
export interface TrustedAppHandshake {
  nonce: string;
}

const TRUSTED_NONCE_PATTERN = /^[A-Za-z0-9]{16,128}$/;

/** nonce 모양 검사 — 되돌림(rhwp-connected)에도 같은 모양만 실어 보낸다. */
export function isTrustedNonceShape(value: unknown): value is string {
  return typeof value === 'string' && TRUSTED_NONCE_PATTERN.test(value);
}

/**
 * studio 페이지 자체가 http(s)가 아닌 커스텀 스킴(예: tauri://localhost)일 때만
 * trusted-app handshake 를 준비한다. http(s) 페이지는 origin 문자열 검증이 가능하므로
 * 종전 동작을 유지하고 null 을 반환한다.
 *
 * SDK 는 nonce 를 iframe URL fragment(`#rhwp-trusted=<nonce>`, 기존 hash 뒤 `&` 이어붙임)와
 * 첫 rhwp-connect 메시지에 함께 실어 보내고, studio 는 둘이 일치하고 sender 가 직계 부모
 * 창일 때만 연결을 받는다.
 */
export function trustedAppHandshakeFromLocation(
  location: { protocol: string; hash: string },
): TrustedAppHandshake | null {
  if (location.protocol === 'http:' || location.protocol === 'https:') return null;
  // 값 뒤가 & 또는 끝이어야 한다 — 긴 nonce를 조용히 잘라 받지 않게 한다.
  const pattern = new RegExp(`(?:^|#|&)${TRUSTED_NONCE_PARAM}=([A-Za-z0-9]{16,128})(?=&|$)`);
  const match = pattern.exec(location.hash ?? '');
  return match ? { nonce: match[1] } : null;
}

/**
 * connect 메시지에 실려 온 nonce 가 기대값과 일치하는지 비교한다. 값이 같은 길이의 문자열일
 * 때만 문자 단위로 비교해 길이로 값을 추측하는 일을 막는다(로컬 앱이라 위협이 크지 않지만
 * 비용도 거의 없다).
 */
export function isTrustedAppConnectNonce(candidate: unknown, expected: string): boolean {
  if (!isTrustedNonceShape(candidate) || candidate.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= candidate.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}
