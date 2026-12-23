import {
  PASSWORD_SAVE_CAPABILITY,
  PasswordSaveError,
  isPasswordSaveMethod,
} from '../../../npm/editor/password-save-contract.js';
import type { PasswordProtectedDocumentExport } from '../../../npm/editor/index.js';
import { StudioCommandError } from '../core/command-error.ts';
import { StudioInitializationError } from '../core/studio-init.ts';
import {
  EMBED_PROTOCOL_VERSION,
  EMBED_CAPABILITIES,
  isConnectAttempt,
  isConnectMessage,
  isRequestAttempt,
  isRequestEnvelope,
  isTrustedAppConnectNonce,
  isTrustedNonceShape,
  isUsableParentOrigin,
  type EmbedConnectAccepted,
  type EmbedResponseEnvelope,
  type TrustedAppHandshake,
} from './protocol.ts';
import {
  normalizeHostShortcutIds,
  type HostShortcutRouter,
} from './host-shortcuts.ts';
import { routeEmbedRequest, type EmbedRpcHandlers } from './rpc-router.ts';
import { isDocumentAgentError } from '../document-agent/types.ts';

interface EmbedRuntimeOptions {
  hostWindow: Window;
  parentWindow: Window;
  handlers: EmbedRpcHandlers;
  subscribeCommandError?: (listener: (payload: unknown) => void) => () => void;
  subscribeDocumentChanged?: (listener: (payload: unknown) => void) => () => void;
  /** 누름틀 진입·이탈. 클라이언트가 `field-focus-events-v1` 을 협상했을 때만 구독한다. */
  subscribeFieldChanged?: (listener: (payload: unknown) => void) => () => void;
  /** 사람 편집 포함 변경 알림. 클라이언트가 `content-change-events-v1` 을 협상했을 때만. */
  subscribeContentChanged?: (listener: (payload: unknown) => void) => () => void;
  /** 캐럿 자리 서식 변경 알림. 클라이언트가 `format-state-v1` 을 협상했을 때만. */
  subscribeFormatChanged?: (listener: (payload: unknown) => void) => () => void;
  /** 보이는 쪽 변경 알림. 클라이언트가 `page-nav-v1` 을 협상했을 때만. */
  subscribePageChanged?: (listener: (payload: unknown) => void) => () => void;
  /**
   * 호스트 소유 단축키 라우터(`host-shortcut-v1`). 클라이언트가 capability 를 협상하고
   * connect 에 `hostShortcuts` 로 아이디를 선언할 때만 연결 port 에 묶인다. 없으면
   * 호스트 단축키 가로채기는 전혀 일어나지 않는다.
   */
  hostShortcutRouter?: HostShortcutRouter;
  /**
   * 커스텀 스킴(예: tauri://localhost) studio 페이지에서의 opt-in trusted-app handshake —
   * `trustedAppHandshakeFromLocation(window.location)` 결과. http(s) 페이지는 origin
   * 문자열 검증이 가능하므로 null(기본)을 유지한다. 이 값이 있을 때만, origin 직렬화가
   * "null"인 부모라도 직계 부모 창이 맞는 nonce 를 보내면 연결을 받는다.
   */
  trustedAppOrigin?: TrustedAppHandshake | null;
}

type EventSubscriptions = Partial<Record<
  'documentChanged' | 'fieldChanged' | 'commandError' | 'contentChanged' | 'formatChanged'
  | 'pageChanged',
  (listener: (payload: unknown) => void) => () => void
>>;

function requestsPasswordSave(capabilities: unknown): boolean {
  return Array.isArray(capabilities) && capabilities.includes(PASSWORD_SAVE_CAPABILITY);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function postPortResponse(port: MessagePort, response: EmbedResponseEnvelope, method?: string): void {
  if (response.result instanceof Uint8Array) {
    const result = response.result.slice();
    port.postMessage({ ...response, result }, [result.buffer]);
  } else if (method === 'exportPasswordProtectedDocument' && response.result) {
    const artifact = response.result as PasswordProtectedDocumentExport;
    const bytes = artifact.bytes.slice();
    port.postMessage({ ...response, result: { ...artifact, bytes } }, [bytes.buffer]);
  } else {
    port.postMessage(response);
  }
}

function releasePort(port: MessagePort | undefined): void {
  if (!port) return;
  port.onmessage = null;
  port.close();
}

function releasePorts(ports: readonly MessagePort[]): void {
  for (const port of ports) releasePort(port);
}

function bindPort(
  port: MessagePort,
  sessionId: string,
  clientCapabilities: readonly string[],
  handlers: EmbedRpcHandlers,
  subscriptions: EventSubscriptions,
  /** connect 메시지에 실려 온 nonce — trusted-app handshake 의 MessageChannel 되돌림. */
  echoNonce?: string,
  /** host-shortcut-v1: 클라이언트가 선언하고 allowlist로 정규화된 아이디. */
  hostShortcuts: readonly string[] = [],
  /** 호스트 단축키를 가로채 발신하는 라우터 — hostShortcuts 가 비면 묶지 않는다. */
  hostShortcutRouter?: HostShortcutRouter,
): () => void {
  port.onmessage = async ({ data }) => {
    if (!isRequestAttempt(data, sessionId)) return;
    const response: EmbedResponseEnvelope = {
      type: 'rhwp-response', version: EMBED_PROTOCOL_VERSION, sessionId, id: data.id,
    };
    if (!isRequestEnvelope(data, sessionId)) {
      response.error = typeof data.version === 'number'
        && Number.isSafeInteger(data.version)
        && data.version !== EMBED_PROTOCOL_VERSION
        ? {
            code: 'UNSUPPORTED_VERSION',
            message: `Unsupported embed protocol version: ${data.version}`,
            supportedVersions: [EMBED_PROTOCOL_VERSION],
          }
        : { code: 'INVALID_REQUEST', message: 'Invalid embed request.' };
      postPortResponse(port, response);
      return;
    }
    const passwordSave = isPasswordSaveMethod(data.method);
    const agentTools = data.method === 'agentTools.list' || data.method === 'agentTools.call';
    const requiredCapability = passwordSave ? PASSWORD_SAVE_CAPABILITY : {
      'agentTools.list': 'agent-tools-v1',
      'agentTools.call': 'agent-tools-v1',
      getCommandErrorState: 'command-error-v1',
      getDocumentState: 'document-state-v1',
      getSelectionContext: 'selection-context-v1',
      applyTextCommand: 'document-agent-command-v1',
      revertTextCommand: 'document-agent-command-v1',
      focusTarget: 'target-navigation-v1',
    }[data.method];
    if ((passwordSave && !handlers.passwordSave)
      || (agentTools && !handlers.agentTools)
      || (requiredCapability && !clientCapabilities.includes(requiredCapability))) {
      response.error = {
        code: 'UNSUPPORTED_CAPABILITY',
        message: `${requiredCapability} was not negotiated by the client.`,
      };
      postPortResponse(port, response);
      return;
    }
    try {
      response.result = await routeEmbedRequest(data.method, data.params, handlers);
    } catch (error) {
      if (passwordSave) {
        const safe = new PasswordSaveError(error instanceof PasswordSaveError ? error.code : undefined);
        response.error = { code: safe.code, message: safe.message };
        postPortResponse(port, response);
        return;
      }
      const documentAgentError = isDocumentAgentError(error) ? error : null;
      const commandError = error instanceof StudioCommandError && clientCapabilities.includes('command-error-v1')
        ? await error.report : undefined;
      response.error = {
        ...(commandError ? { commandError } : {}),
        code: commandError?.code ?? documentAgentError?.code
          ?? (error instanceof StudioInitializationError ? error.code : 'RPC_ERROR'),
        message: errorText(error),
        ...(typeof documentAgentError?.recovered === 'boolean'
          ? { recovered: documentAgentError.recovered }
          : {}),
      };
    }
    postPortResponse(port, response, data.method);
  };
  port.start();
  const connected: EmbedConnectAccepted = {
    type: 'rhwp-connected', version: EMBED_PROTOCOL_VERSION, sessionId,
    capabilities: EMBED_CAPABILITIES.filter(capability => {
      if (capability === 'agent-tools-v1') return handlers.agentTools !== undefined;
      return capability !== PASSWORD_SAVE_CAPABILITY
        || (handlers.passwordSave !== undefined && clientCapabilities.includes(capability));
    }),
  };
  if (echoNonce !== undefined) connected.nonce = echoNonce;
  port.postMessage(connected);
  const offs = (Object.keys(subscriptions) as Array<keyof EventSubscriptions>).map((event) =>
    subscriptions[event]!((payload) => {
      port.postMessage({
        type: 'rhwp-event',
        version: EMBED_PROTOCOL_VERSION,
        sessionId,
        event,
        payload,
      });
    }));
  // 호스트 단축키는 이벤트 구독이 아니라 connect 시 선언으로 묶인다 — 키다운을 이 port 로
  // 되돌리는 발신 함수만 라우터에 남기고, 정리 때는 선언을 비워 가로채기를 끝낸다.
  if (hostShortcutRouter && hostShortcuts.length > 0) {
    hostShortcutRouter.configure(hostShortcuts, (commandId) => {
      port.postMessage({
        type: 'rhwp-event',
        version: EMBED_PROTOCOL_VERSION,
        sessionId,
        event: 'hostShortcut',
        payload: { schemaVersion: 1, commandId },
      });
    });
  }
  return () => {
    for (const off of offs) off();
    hostShortcutRouter?.reset();
  };
}

function rejectConnect(port: MessagePort, attempt: { version: number; sessionId: string }): void {
  port.start();
  port.postMessage({
    type: 'rhwp-connect-error',
    version: EMBED_PROTOCOL_VERSION,
    sessionId: attempt.sessionId,
    error: {
      code: attempt.version === EMBED_PROTOCOL_VERSION
        ? 'UNSUPPORTED_CAPABILITY'
        : 'UNSUPPORTED_VERSION',
      message: attempt.version === EMBED_PROTOCOL_VERSION
        ? '필수 embed capability를 지원하지 않습니다.'
        : `지원하지 않는 embed protocol version: ${attempt.version}`,
      supportedVersions: [EMBED_PROTOCOL_VERSION],
    },
  });
  releasePort(port);
}

async function handleLegacy(
  event: MessageEvent,
  handlers: EmbedRpcHandlers,
): Promise<void> {
  const message = event.data;
  const isHwpctl = message?.type === 'hwpctl-load' && message.data;
  if (!isHwpctl && (message?.type !== 'rhwp-request' || !message.method)) return;
  const method = isHwpctl ? 'loadFile' : message.method;
  const params = isHwpctl ? message : message.params;
  const response: Record<string, unknown> = { type: 'rhwp-response', id: message.id };
  if (isPasswordSaveMethod(method)) {
    const error = new PasswordSaveError('UNSUPPORTED_TRANSPORT');
    response.error = { code: error.code, message: error.message };
    const targetOrigin = isUsableParentOrigin(event.origin) ? event.origin : '*';
    (event.source as WindowProxy | null)?.postMessage(response, { targetOrigin });
    return;
  }
  try {
    if (method === 'applyTextCommand' || method === 'revertTextCommand' || method.startsWith?.('agentTools.')) {
      throw new Error('Legacy embed transport cannot execute document mutations.');
    }
    const result = await routeEmbedRequest(method, params, handlers, true);
    response.result = result instanceof Uint8Array ? Array.from(result) : result;
  } catch (error) {
    response.error = errorText(error);
  }
  (event.source as WindowProxy | null)?.postMessage(response, { targetOrigin: event.origin });
}

export function installEmbedRuntime(options: EmbedRuntimeOptions): () => void {
  const ports = new Set<MessagePort>();
  const isTopLevelSameWindow = options.parentWindow === options.hostWindow;
  let binding: {
    origin: string;
    sessionId: string;
    port: MessagePort;
    offEvents: () => void;
  } | null = null;
  const onMessage = (event: MessageEvent) => {
    const transferredPorts = Array.from(event.ports);
    // Custom-scheme top-level hosts can transfer a port using a metadata-only
    // handshake. The source identity check still excludes every iframe peer.
    const isTopLevelRequest = isTopLevelSameWindow
      && (event.data?.type === 'rhwp-request'
        || (event.data?.type === 'rhwp-connect' && transferredPorts.length > 0
          && options.handlers.passwordSave && requestsPasswordSave(event.data.capabilities)));
    // trusted-app 모드: origin 직렬화가 "null"인 부모(예: WKWebView 의 tauri://localhost)는
    // origin 문자열로 검증할 수 없다. 직계 부모 창(event.source 검사는 아래 공통 gate 가 한다)이
    // SDK 가 fragment 로 실어 온 nonce 와 같은 nonce 를 connect 에 담아 보낼 때만 문을 연다.
    // nonce 가 없는 기본 동작(다른 모든 호스트)은 그대로다.
    const trustedHandshake = options.trustedAppOrigin ?? null;
    const isTrustedAppConnect = trustedHandshake !== null
      && event.data?.type === 'rhwp-connect'
      && isTrustedAppConnectNonce(event.data.nonce, trustedHandshake.nonce);
    if (
      event.source !== options.parentWindow
      || (!isUsableParentOrigin(event.origin) && !isTopLevelRequest && !isTrustedAppConnect)
    ) {
      releasePorts(transferredPorts);
      return;
    }
    const port = event.data?.type === 'rhwp-connect' ? transferredPorts.shift() : undefined;
    releasePorts(transferredPorts);
    if (binding && event.origin !== binding.origin) {
      releasePort(port);
      return;
    }
    if (port) {
      if (!isConnectAttempt(event.data)) {
        releasePort(port);
        return;
      }
      if (!isConnectMessage(event.data)) {
        rejectConnect(port, event.data);
        return;
      }
      if (binding) {
        releasePort(port);
        return;
      }
      ports.add(port);
      const capabilities = event.data.capabilities;
      // connect 에 실려 온 nonce 는 그대로 rhwp-connected 로 되돌린다 — trusted-app
      // handshake 의 SDK 쪽 확인용. nonce 없는 기존 연결은 종전과 같은 envelope 이다.
      const echoNonce = isTrustedNonceShape(event.data.nonce) ? event.data.nonce : undefined;
      const subscriptions: EventSubscriptions = {};
      if (capabilities.includes('command-error-v1') && options.subscribeCommandError) {
        subscriptions.commandError = options.subscribeCommandError;
      }
      if (capabilities.includes('document-change-events-v1') && options.subscribeDocumentChanged) {
        subscriptions.documentChanged = options.subscribeDocumentChanged;
      }
      if (capabilities.includes('field-focus-events-v1') && options.subscribeFieldChanged) {
        subscriptions.fieldChanged = options.subscribeFieldChanged;
      }
      if (capabilities.includes('content-change-events-v1') && options.subscribeContentChanged) {
        subscriptions.contentChanged = options.subscribeContentChanged;
      }
      if (capabilities.includes('format-state-v1') && options.subscribeFormatChanged) {
        subscriptions.formatChanged = options.subscribeFormatChanged;
      }
      if (capabilities.includes('page-nav-v1') && options.subscribePageChanged) {
        subscriptions.pageChanged = options.subscribePageChanged;
      }
      // 호스트 단축키는 capability 협상 + connect 의 hostShortcuts 선언이 모두 있을 때만
      // 연다. 정규화로 allowlist 밖 값은 버려진다.
      const hostShortcuts = capabilities.includes('host-shortcut-v1')
        ? normalizeHostShortcutIds(event.data.hostShortcuts)
        : [];
      const offEvents = bindPort(
        port,
        event.data.sessionId,
        capabilities,
        options.handlers,
        subscriptions,
        echoNonce,
        hostShortcuts,
        options.hostShortcutRouter,
      );
      binding = { origin: event.origin, sessionId: event.data.sessionId, port, offEvents };
      return;
    }
    if (binding && !isPasswordSaveMethod(event.data?.method)) return;
    void handleLegacy(event, options.handlers);
  };
  options.hostWindow.addEventListener('message', onMessage);
  return () => {
    options.hostWindow.removeEventListener('message', onMessage);
    binding?.offEvents();
    for (const port of ports) releasePort(port);
    ports.clear();
    binding = null;
  };
}
