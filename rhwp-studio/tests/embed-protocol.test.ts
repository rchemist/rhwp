import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  EMBED_CAPABILITIES,
  isConnectMessage,
  isRequestEnvelope,
  isUsableParentOrigin,
  trustedAppHandshakeFromLocation,
} from '../src/embed/protocol.ts';
import { routeEmbedRequest, type EmbedRpcHandlers } from '../src/embed/rpc-router.ts';
import { installEmbedRuntime } from '../src/embed/runtime.ts';
import { DocumentAgentError } from '../src/document-agent/types.ts';

test('renderer diagnostics v1 keeps auto intent in the additive selection field', () => {
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(
    source,
    /renderBackendRequest\.backend === 'auto'[\s\S]*?backend: 'canvas2d'[\s\S]*?backend: diagnosticsBackendRequest/,
  );
  assert.match(
    source,
    /getRendererDiagnostics\(pageIndex\)[\s\S]*?request: rendererRuntimeRequest[\s\S]*?selection,/,
  );
});

test('main.ts는 호스트 저장 완료 API completeHostSave를 window.rhwpStudio로 노출한다 (#2660)', () => {
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  // 코어: markClean('host-save') 후 draft 삭제 "완료"까지 await — 팝업 close 안전 계약
  assert.match(
    source,
    /async function completeHostSave\(fileName\?: string\)[\s\S]*?markClean\('host-save'\)[\s\S]*?await autosaveManager\.discardCurrentDraft\('host-save'\)[\s\S]*?wasDirty/,
  );
  // window 공개 API: DEV 전용이 아닌 무조건 노출
  assert.match(source, /\.rhwpStudio = \{\s*\n?\s*notifySaved:/);
  // embed RPC 핸들러도 동일 코어를 사용한다
  assert.match(source, /async notifySaved\(fileName\)[\s\S]*?completeHostSave\(fileName\)/);
});

test('embed protocol은 capability를 포함한 v1 connect와 session-bound request만 허용한다', () => {
  assert.equal(isConnectMessage({
    type: 'rhwp-connect', version: 1, sessionId: 's-1', capabilities: EMBED_CAPABILITIES,
  }), true);
  assert.equal(isConnectMessage({ type: 'rhwp-connect', version: 1, sessionId: 's-1' }), false);
  assert.equal(isConnectMessage({ type: 'rhwp-connect', version: 2, sessionId: 's-1' }), false);
  assert.equal(isConnectMessage({ type: 'rhwp-connect', version: 1, sessionId: '' }), false);
  assert.deepEqual(EMBED_CAPABILITIES, [
    'transferable-array-buffer',
    'hml-export',
    'renderer-diagnostics-v1',
    'font-decision-trace-v1',
    'notify-saved-v1',
    // 브리지 확장(P4). 프로토콜 세대는 1 을 유지하고 capability 로만 넓힌다 —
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
    // 호스트 통합 확장(맥 작업대) — 프로토콜 세대는 1, capability 로만 넓힌다.
    'content-change-events-v1',
    'host-shortcut-v1',
    'format-state-v1',
    'page-nav-v1',
    'agent-tools-v1',
    'password-save-v1',
  ]);

  assert.equal(isRequestEnvelope({
    type: 'rhwp-request', version: 1, sessionId: 's-1', id: 1, method: 'ready', params: {},
  }, 's-1'), true);
  assert.equal(isRequestEnvelope({
    type: 'rhwp-request', version: 1, sessionId: 'other', id: 1, method: 'ready', params: {},
  }, 's-1'), false);
  assert.equal(isUsableParentOrigin('https://host.example'), true);
  assert.equal(isUsableParentOrigin('null'), false);
});

test('embed router는 binary load와 unknown method를 공개 동작으로 처리한다', async () => {
  let loaded: Uint8Array | undefined;
  const handlers: EmbedRpcHandlers = {
    ready: async () => true,
    loadFile: async (data) => {
      loaded = data;
      return { pageCount: 2 };
    },
    pageCount: async () => 2,
    getRendererDiagnostics: async (page) => rendererDiagnostics(page),
    getFontDecisionTrace: async (page, maxCharacters) => ({ page, maxCharacters } as never),
    getPageSvg: async () => '<svg/>',
    exportHwp: async () => new Uint8Array([1]),
    exportHwpx: async () => new Uint8Array([2]),
    exportHml: async () => new Uint8Array([3]),
    getHmlSaveState: async () => ({ sourceFormat: 'hml', hmlSavable: true, blockers: [] }),
    exportHwpVerify: async () => ({ recovered: true }),
    notifySaved: async () => ({ ok: true as const, wasDirty: true }),
  };

  assert.deepEqual(
    await routeEmbedRequest('loadFile', { data: new Uint8Array([3, 4]), fileName: 'a.hwp' }, handlers),
    { pageCount: 2 },
  );
  assert.deepEqual([...(loaded ?? [])], [3, 4]);
  assert.deepEqual(
    await routeEmbedRequest('getRendererDiagnostics', { page: 3 }, handlers),
    rendererDiagnostics(3),
  );
  assert.deepEqual(
    await routeEmbedRequest('getFontDecisionTrace', {
      page: 2,
      limits: { maxCharacters: 17 },
    }, handlers),
    { page: 2, maxCharacters: 17 },
  );
  for (const params of [
    { page: -1 },
    { page: 0, limits: { maxCharacters: 0 } },
    { page: 0, limits: { maxCharacters: 4097 } },
    { page: 0, limits: { maxCharacters: 1.5 } },
    { page: 0, limits: null },
    { page: 0, limits: { unknown: 1 } },
    { page: 0, backend: 'canvas2d' },
  ]) {
    await assert.rejects(
      () => routeEmbedRequest('getFontDecisionTrace', params, handlers),
      /page must|maxCharacters must|limits must|unknown field/,
    );
  }
  await assert.rejects(
    () => routeEmbedRequest('getRendererDiagnostics', { page: -1 }, handlers),
    /page must be a non-negative safe integer/,
  );
  for (const page of ['', false, [], '3', Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(
      () => routeEmbedRequest('getRendererDiagnostics', { page }, handlers),
      /page must be a non-negative safe integer/,
    );
  }
  await assert.rejects(() => routeEmbedRequest('missing', {}, handlers), /Unknown method: missing/);
  assert.deepEqual(await routeEmbedRequest('exportHml', {}, handlers), new Uint8Array([3]));
  assert.deepEqual(await routeEmbedRequest('getHmlSaveState', {}, handlers), {
    sourceFormat: 'hml',
    hmlSavable: true,
    blockers: [],
  });
  await assert.rejects(
    () => routeEmbedRequest('loadFile', { data: [3, 4], fileName: 'legacy.hwp' }, handlers),
    /binary data/,
  );
});

test('embed router getPageSvg는 profile 생략 시 종전 호출, 허용값만 전달한다', async () => {
  const calls: Array<{ page: number; profile?: string }> = [];
  const handlers = {
    getPageSvg: async (page: number, profile?: string) => {
      calls.push({ page, profile });
      return '<svg/>';
    },
  } as unknown as EmbedRpcHandlers;

  assert.equal(await routeEmbedRequest('getPageSvg', { page: 1 }, handlers), '<svg/>');
  await routeEmbedRequest('getPageSvg', {}, handlers);
  for (const profile of ['fastPreview', 'screen', 'print', 'highQuality']) {
    await routeEmbedRequest('getPageSvg', { page: 2, profile }, handlers);
  }
  assert.deepEqual(calls, [
    { page: 1, profile: undefined },
    { page: 0, profile: undefined },
    { page: 2, profile: 'fastPreview' },
    { page: 2, profile: 'screen' },
    { page: 2, profile: 'print' },
    { page: 2, profile: 'highQuality' },
  ]);
  for (const profile of ['Print', '', null, 1]) {
    await assert.rejects(
      () => routeEmbedRequest('getPageSvg', { page: 0, profile }, handlers),
      /profile must be one of/,
    );
  }
  assert.equal(calls.length, 6);
});

test('embed router는 document-agent v1 command와 target을 strict DTO로만 전달한다', async () => {
  const calls: Array<{ method: string; value?: unknown }> = [];
  const target = {
    kind: 'body_paragraph' as const,
    section: 0,
    paragraph: 2,
    charOffset: 0 as const,
    length: 7,
  };
  const apply = {
    schemaVersion: 1 as const,
    commandId: 'cmd-1',
    expectedDocumentEpoch: 2,
    expectedChangeSeq: 3,
    expectedDocumentSha256: 'a'.repeat(64),
    target,
    expectedBeforeSha256: 'b'.repeat(64),
    expectedFormatSha256: 'c'.repeat(64),
    expectedAdjacentContextSha256: 'd'.repeat(64),
    replacement: '새 문단',
  };
  const revert = {
    schemaVersion: 1 as const,
    commandId: 'cmd-1',
    expectedDocumentEpoch: 2,
    expectedChangeSeq: 4,
    expectedAfterDocumentSha256: 'e'.repeat(64),
    expectedAfterSha256: 'f'.repeat(64),
  };
  const handlers = {
    getDocumentState: async () => { calls.push({ method: 'state' }); return { ok: true }; },
    getSelectionContext: async () => { calls.push({ method: 'selection' }); return { ok: true }; },
    applyTextCommand: async (value: unknown) => { calls.push({ method: 'apply', value }); return { ok: true }; },
    revertTextCommand: async (value: unknown) => { calls.push({ method: 'revert', value }); return { ok: true }; },
    focusTarget: async (value: unknown) => { calls.push({ method: 'focus', value }); return { ok: true }; },
  } as EmbedRpcHandlers;

  await routeEmbedRequest('getDocumentState', {}, handlers);
  await routeEmbedRequest('getSelectionContext', {}, handlers);
  await routeEmbedRequest('applyTextCommand', { command: apply }, handlers);
  await routeEmbedRequest('revertTextCommand', { command: revert }, handlers);
  await routeEmbedRequest('focusTarget', { target }, handlers);
  assert.deepEqual(calls, [
    { method: 'state' },
    { method: 'selection' },
    { method: 'apply', value: apply },
    { method: 'revert', value: revert },
    { method: 'focus', value: target },
  ]);

  for (const [method, params] of [
    ['getDocumentState', { extra: true }],
    ['getSelectionContext', { extra: true }],
    ['applyTextCommand', { command: { ...apply, extra: true } }],
    ['applyTextCommand', { command: { ...apply, expectedChangeSeq: Number.NaN } }],
    ['applyTextCommand', { command: { ...apply, replacement: 'line1\nline2' } }],
    ['revertTextCommand', { command: { ...revert, expectedAfterSha256: 'bad' } }],
    ['focusTarget', { target: { ...target, charOffset: 1 } }],
    ['focusTarget', { target: { ...target, length: 4001 } }],
  ] as const) {
    await assert.rejects(
      () => routeEmbedRequest(method, params, handlers),
      (error: unknown) => (error as { code?: string }).code === 'INVALID_COMMAND',
    );
  }
});

test('embed runtime은 parent의 exact origin에서 v1 port session을 설치한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) { messageListener = listener; },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const handlers: EmbedRpcHandlers = {
    ready: async () => true,
    loadFile: async () => ({ pageCount: 1 }),
    pageCount: async () => 7,
    getRendererDiagnostics: async (page) => rendererDiagnostics(page),
    getPageSvg: async () => '<svg/>',
    exportHwp: async () => new Uint8Array([1]),
    exportHwpx: async () => new Uint8Array([2]),
    exportHml: async () => new Uint8Array([3]),
    getHmlSaveState: async () => ({ sourceFormat: 'hml', hmlSavable: true, blockers: [] }),
    exportHwpVerify: async () => ({ recovered: true }),
    notifySaved: async () => ({ ok: true as const, wasDirty: true }),
  };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers,
  });
  const channel = new MessageChannel();
  const messages: unknown[] = [];
  const received = new Promise<void>((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      messages.push(data);
      if (data.type === 'rhwp-connected') {
        channel.port1.postMessage({
          type: 'rhwp-request', version: 1, sessionId: 'session-a',
          id: 4, method: 'pageCount', params: {},
        });
      } else {
        resolve();
      }
    };
  });
  channel.port1.start();

  messageListener({
    data: {
      type: 'rhwp-connect', version: 1, sessionId: 'session-a',
      capabilities: ['transferable-array-buffer', 'hml-export'],
    },
    source: parentWindow,
    origin: 'https://host.example',
    ports: [channel.port2],
  } as unknown as MessageEvent);
  await received;

  assert.deepEqual(messages, [
    {
      type: 'rhwp-connected', version: 1, sessionId: 'session-a',
      capabilities: EMBED_CAPABILITIES.filter(capability => !['password-save-v1', 'agent-tools-v1'].includes(capability)),
    },
    { type: 'rhwp-response', version: 1, sessionId: 'session-a', id: 4, result: 7 },
  ]);
  cleanup();
  channel.port1.close();
});

test('embed runtime은 custom scheme 최상위 same-window legacy 요청을 처리한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  let resolveResponse: (value: unknown) => void = () => {};
  const response = new Promise<unknown>((resolve) => { resolveResponse = resolve; });
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
    postMessage(message: unknown, options: unknown) { resolveResponse({ message, options }); },
  };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: hostWindow as unknown as Window,
    handlers: { ready: async () => true } as EmbedRpcHandlers,
  });

  try {
    messageListener({
      data: { type: 'rhwp-request', id: 2396, method: 'ready', params: {} },
      source: hostWindow,
      origin: 'alhangeul-studio://app',
      ports: [],
    } as unknown as MessageEvent);

    assert.deepEqual(await Promise.race([
      response,
      new Promise((_, reject) => setTimeout(() => reject(new Error('legacy response timeout')), 50)),
    ]), {
      message: { type: 'rhwp-response', id: 2396, result: true },
      options: { targetOrigin: 'alhangeul-studio://app' },
    });
  } finally {
    cleanup();
  }
});

test('embed runtime은 custom scheme 최상위 v1 connect를 거부한 뒤 legacy 요청을 처리한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  let readyCalls = 0;
  let resolveResponse: (value: unknown) => void = () => {};
  const response = new Promise<unknown>((resolve) => { resolveResponse = resolve; });
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
    postMessage(message: unknown, options: unknown) { resolveResponse({ message, options }); },
  };
  const connectPort = {
    onmessage: null,
    closed: false,
    messages: [] as unknown[],
    start() {},
    postMessage(message: unknown) { this.messages.push(message); },
    close() { this.closed = true; },
  };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: hostWindow as unknown as Window,
    handlers: {
      ready: async () => { readyCalls += 1; return true; },
    } as EmbedRpcHandlers,
  });

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'custom-top-level',
        capabilities: ['transferable-array-buffer'],
      },
      source: hostWindow,
      origin: 'alhangeul-studio://app',
      ports: [connectPort],
    } as unknown as MessageEvent);

    assert.equal(connectPort.closed, true);
    assert.deepEqual(connectPort.messages, []);

    messageListener({
      data: { type: 'rhwp-request', id: 2396, method: 'ready', params: {} },
      source: hostWindow,
      origin: 'alhangeul-studio://app',
      ports: [],
    } as unknown as MessageEvent);

    assert.deepEqual(await Promise.race([
      response,
      new Promise((_, reject) => setTimeout(() => reject(new Error('legacy response timeout')), 50)),
    ]), {
      message: { type: 'rhwp-response', id: 2396, result: true },
      options: { targetOrigin: 'alhangeul-studio://app' },
    });
    assert.equal(readyCalls, 1);
  } finally {
    cleanup();
  }
});

test('embed runtime은 custom scheme iframe parent와 forged sibling 요청을 거부한다', () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  let readyCalls = 0;
  let responses = 0;
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() { responses += 1; } };
  const siblingWindow = { postMessage() { responses += 1; } };
  const port = () => ({
    onmessage: null,
    closed: false,
    start() {},
    postMessage() {},
    close() { this.closed = true; },
  });
  const iframePort = port();
  const siblingPort = port();
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {
      ready: async () => { readyCalls += 1; return true; },
    } as EmbedRpcHandlers,
  });

  messageListener({
    data: { type: 'rhwp-request', id: 1, method: 'ready', params: {} },
    source: parentWindow,
    origin: 'alhangeul-studio://app',
    ports: [iframePort],
  } as unknown as MessageEvent);
  messageListener({
    data: { type: 'rhwp-request', id: 2, method: 'ready', params: {} },
    source: siblingWindow,
    origin: 'alhangeul-studio://app',
    ports: [siblingPort],
  } as unknown as MessageEvent);

  assert.equal(readyCalls, 0);
  assert.equal(responses, 0);
  assert.equal(iframePort.closed, true);
  assert.equal(siblingPort.closed, true);
  cleanup();
});

test('exportHml transferable 응답은 WASM 소유 bytes를 detach하지 않는다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const source = new Uint8Array([10, 20, 30]);
  const handlers = {
    exportHml: async () => source,
  } as EmbedRpcHandlers;
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers,
  });
  const channel = new MessageChannel();
  const response = new Promise<unknown>((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      if (data.type === 'rhwp-connected') {
        channel.port1.postMessage({
          type: 'rhwp-request', version: 1, sessionId: 'hml-transfer',
          id: 1, method: 'exportHml', params: {},
        });
      } else {
        resolve(data);
      }
    };
    channel.port1.start();
  });

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'hml-transfer',
        capabilities: ['transferable-array-buffer', 'hml-export'],
      },
      source: parentWindow, origin: 'https://host.example', ports: [channel.port2],
    } as unknown as MessageEvent);
    const message = await response as { result: Uint8Array };

    assert.deepEqual([...message.result], [10, 20, 30]);
    assert.deepEqual([...source], [10, 20, 30]);
    assert.equal(source.buffer.byteLength, 3);
  } finally {
    cleanup();
    channel.port1.close();
  }
});

test('exportHml 실패는 bytes 없이 error-only envelope를 반환한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {
      exportHml: async () => { throw new Error('HML_SOURCE_REQUIRED: blocked'); },
    } as EmbedRpcHandlers,
  });
  const channel = new MessageChannel();
  const response = new Promise<Record<string, unknown>>((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      if (data.type === 'rhwp-connected') {
        channel.port1.postMessage({
          type: 'rhwp-request', version: 1, sessionId: 'hml-error',
          id: 2, method: 'exportHml', params: {},
        });
      } else {
        resolve(data);
      }
    };
    channel.port1.start();
  });

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'hml-error',
        capabilities: ['transferable-array-buffer', 'hml-export'],
      },
      source: parentWindow, origin: 'https://host.example', ports: [channel.port2],
    } as unknown as MessageEvent);
    const message = await response;

    assert.equal(Object.hasOwn(message, 'result'), false);
    assert.deepEqual(message.error, {
      code: 'RPC_ERROR', message: 'HML_SOURCE_REQUIRED: blocked',
    });
  } finally {
    cleanup();
    channel.port1.close();
  }
});

test('embed runtime은 document-agent allowlist 오류와 recovered 상태를 그대로 전달한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {
      getDocumentState: async () => {
        throw new DocumentAgentError('RENDER_FAILED', 'render failed', true);
      },
    } as EmbedRpcHandlers,
  });
  const channel = new MessageChannel();
  const response = new Promise<unknown>((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      if (data.type === 'rhwp-connected') {
        channel.port1.postMessage({
          type: 'rhwp-request', version: 1, sessionId: 'agent-error',
          id: 5, method: 'getDocumentState', params: {},
        });
      } else {
        resolve(data);
      }
    };
    channel.port1.start();
  });

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'agent-error',
        capabilities: ['transferable-array-buffer', 'document-state-v1'],
      },
      source: parentWindow,
      origin: 'https://host.example',
      ports: [channel.port2],
    } as unknown as MessageEvent);
    assert.deepEqual(await response, {
      type: 'rhwp-response', version: 1, sessionId: 'agent-error', id: 5,
      error: { code: 'RENDER_FAILED', message: 'render failed', recovered: true },
    });
  } finally {
    cleanup();
    channel.port1.close();
  }
});

test('embed runtime은 client가 협상하지 않은 document-agent method를 dispatch하지 않는다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  let mutationCalls = 0;
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {
      applyTextCommand: async () => {
        mutationCalls += 1;
        return {} as never;
      },
    } as EmbedRpcHandlers,
  });
  const channel = new MessageChannel();
  const response = new Promise<unknown>((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      if (data.type === 'rhwp-connected') {
        channel.port1.postMessage({
          type: 'rhwp-request', version: 1, sessionId: 'no-agent-cap',
          id: 55, method: 'applyTextCommand', params: {},
        });
      } else {
        resolve(data);
      }
    };
    channel.port1.start();
  });

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'no-agent-cap',
        capabilities: ['transferable-array-buffer'],
      },
      source: parentWindow,
      origin: 'https://host.example',
      ports: [channel.port2],
    } as unknown as MessageEvent);
    assert.deepEqual(await response, {
      type: 'rhwp-response', version: 1, sessionId: 'no-agent-cap', id: 55,
      error: {
        code: 'UNSUPPORTED_CAPABILITY',
        message: 'document-agent-command-v1 was not negotiated by the client.',
      },
    });
    assert.equal(mutationCalls, 0);
  } finally {
    cleanup();
    channel.port1.close();
  }
});

test('embed legacy transport는 document mutation method를 dispatch하지 않는다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  let mutationCalls = 0;
  let resolveResponse: (value: unknown) => void = () => {};
  const response = new Promise<unknown>((resolve) => { resolveResponse = resolve; });
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = {
    postMessage(message: unknown) { resolveResponse(message); },
  };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {
      applyTextCommand: async () => {
        mutationCalls += 1;
        return {} as never;
      },
    } as EmbedRpcHandlers,
  });

  try {
    messageListener({
      data: { type: 'rhwp-request', id: 77, method: 'applyTextCommand', params: {} },
      source: parentWindow,
      origin: 'https://host.example',
      ports: [],
    } as unknown as MessageEvent);

    assert.deepEqual(await Promise.race([
      response,
      new Promise((_, reject) => setTimeout(() => reject(new Error('legacy response timeout')), 50)),
    ]), {
      type: 'rhwp-response',
      id: 77,
      error: 'Legacy embed transport cannot execute document mutations.',
    });
    assert.equal(mutationCalls, 0);
  } finally {
    cleanup();
  }
});

test('embed runtime은 bound port에 documentChanged v1 event를 전달하고 cleanup한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  let emitDocumentChanged: (payload: unknown) => void = () => {};
  let unsubscribed = 0;
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
    subscribeDocumentChanged(listener) {
      emitDocumentChanged = listener;
      return () => { unsubscribed += 1; };
    },
  });
  const channel = new MessageChannel();
  const eventPayload = {
    schemaVersion: 1,
    reason: 'agent_apply',
    documentEpoch: 2,
    changeSeq: 1,
    commandId: 'cmd-1',
  };
  const eventMessage = new Promise<unknown>((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      if (data.type === 'rhwp-connected') emitDocumentChanged(eventPayload);
      if (data.type === 'rhwp-event') resolve(data);
    };
    channel.port1.start();
  });

  messageListener({
    data: {
      type: 'rhwp-connect', version: 1, sessionId: 'agent-event',
      capabilities: ['transferable-array-buffer', 'document-change-events-v1'],
    },
    source: parentWindow,
    origin: 'https://host.example',
    ports: [channel.port2],
  } as unknown as MessageEvent);

  assert.deepEqual(await eventMessage, {
    type: 'rhwp-event', version: 1, sessionId: 'agent-event',
    event: 'documentChanged', payload: eventPayload,
  });
  cleanup();
  assert.equal(unsubscribed, 1);
  channel.port1.close();
});

function rendererDiagnostics(page: number) {
  return {
    schemaVersion: 1 as const,
    request: null,
    initialized: true,
    initializationError: null,
    effectiveBackend: 'canvaskit' as const,
    backendFallbackReason: null,
    selection: null,
    page: { index: page, canvaskit: null },
  };
}

test('embed runtime은 bound session의 malformed request에만 구조화된 오류를 반환한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) { messageListener = listener; },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
  });
  const channel = new MessageChannel();
  const messages: unknown[] = [];
  let resolveConnected: () => void = () => {};
  let resolveInvalid: (message: unknown) => void = () => {};
  const connected = new Promise<void>((resolve) => { resolveConnected = resolve; });
  const invalidResponse = new Promise<unknown>((resolve) => { resolveInvalid = resolve; });
  channel.port1.onmessage = ({ data }) => {
    messages.push(data);
    if (data.type === 'rhwp-connected') resolveConnected();
    if (data.type === 'rhwp-response') resolveInvalid(data);
  };
  channel.port1.start();

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'session-a',
        capabilities: ['transferable-array-buffer'],
      },
      source: parentWindow, origin: 'https://host.example', ports: [channel.port2],
    } as unknown as MessageEvent);
    await connected;
    channel.port1.postMessage({
      type: 'rhwp-request', version: 1, sessionId: 'session-a', id: 7, method: '',
    });
    channel.port1.postMessage({
      type: 'rhwp-request', version: 1, sessionId: 'other', id: 8, method: '',
    });
    channel.port1.postMessage({
      type: 'rhwp-request', version: 1, sessionId: 'session-a',
      id: Number.MAX_SAFE_INTEGER + 1, method: '',
    });

    assert.deepEqual(await Promise.race([
      invalidResponse,
      new Promise((_, reject) => setTimeout(() => reject(new Error('INVALID_REQUEST timeout')), 50)),
    ]), {
      type: 'rhwp-response', version: 1, sessionId: 'session-a', id: 7,
      error: { code: 'INVALID_REQUEST', message: 'Invalid embed request.' },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(messages.length, 2);
  } finally {
    cleanup();
    channel.port1.close();
  }
});

test('embed runtime은 bound session의 unsupported request version을 명시적으로 거부한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) { messageListener = listener; },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
  });
  const channel = new MessageChannel();
  let resolveConnected: () => void = () => {};
  let resolveMismatch: (message: unknown) => void = () => {};
  const connected = new Promise<void>((resolve) => { resolveConnected = resolve; });
  const mismatchResponse = new Promise<unknown>((resolve) => { resolveMismatch = resolve; });
  channel.port1.onmessage = ({ data }) => {
    if (data.type === 'rhwp-connected') resolveConnected();
    if (data.type === 'rhwp-response') resolveMismatch(data);
  };
  channel.port1.start();

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'session-a',
        capabilities: ['transferable-array-buffer'],
      },
      source: parentWindow, origin: 'https://host.example', ports: [channel.port2],
    } as unknown as MessageEvent);
    await connected;
    channel.port1.postMessage({
      type: 'rhwp-request', version: 2, sessionId: 'session-a', id: 9, method: 'pageCount',
    });

    assert.deepEqual(await Promise.race([
      mismatchResponse,
      new Promise((_, reject) => setTimeout(() => reject(new Error('UNSUPPORTED_VERSION timeout')), 50)),
    ]), {
      type: 'rhwp-response', version: 1, sessionId: 'session-a', id: 9,
      error: {
        code: 'UNSUPPORTED_VERSION',
        message: 'Unsupported embed protocol version: 2',
        supportedVersions: [1],
      },
    });
  } finally {
    cleanup();
    channel.port1.close();
  }
});

test('embed runtime은 bound session의 missing/non-numeric version을 malformed로 거부한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) { messageListener = listener; },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
  });
  const channel = new MessageChannel();
  let resolveConnected: () => void = () => {};
  const malformedMessages: unknown[] = [];
  let resolveMalformed: (messages: unknown[]) => void = () => {};
  const connected = new Promise<void>((resolve) => { resolveConnected = resolve; });
  const malformedResponses = new Promise<unknown[]>((resolve) => { resolveMalformed = resolve; });
  channel.port1.onmessage = ({ data }) => {
    if (data.type === 'rhwp-connected') resolveConnected();
    if (data.type === 'rhwp-response') {
      malformedMessages.push(data);
      if (malformedMessages.length === 2) resolveMalformed(malformedMessages);
    }
  };
  channel.port1.start();

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'session-a',
        capabilities: ['transferable-array-buffer'],
      },
      source: parentWindow, origin: 'https://host.example', ports: [channel.port2],
    } as unknown as MessageEvent);
    await connected;
    channel.port1.postMessage({
      type: 'rhwp-request', sessionId: 'session-a', id: 10, method: 'pageCount',
    });
    channel.port1.postMessage({
      type: 'rhwp-request', version: '2', sessionId: 'session-a', id: 11, method: 'pageCount',
    });

    assert.deepEqual(await Promise.race([
      malformedResponses,
      new Promise((_, reject) => setTimeout(() => reject(new Error('INVALID_REQUEST timeout')), 50)),
    ]), [
      {
        type: 'rhwp-response', version: 1, sessionId: 'session-a', id: 10,
        error: { code: 'INVALID_REQUEST', message: 'Invalid embed request.' },
      },
      {
        type: 'rhwp-response', version: 1, sessionId: 'session-a', id: 11,
        error: { code: 'INVALID_REQUEST', message: 'Invalid embed request.' },
      },
    ]);
  } finally {
    cleanup();
    channel.port1.close();
  }
});

test('embed runtime은 첫 v1 origin/session/port만 사용하고 이후 legacy dispatch를 막는다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  let pageCountCalls = 0;
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) { messageListener = listener; },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const handlers = {
    pageCount: async () => { pageCountCalls += 1; return 1; },
  } as EmbedRpcHandlers;
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers,
  });
  const first = new MessageChannel();
  first.port1.start();
  messageListener({
    data: {
      type: 'rhwp-connect', version: 1, sessionId: 'first',
      capabilities: ['transferable-array-buffer'],
    },
    source: parentWindow, origin: 'https://host.example', ports: [first.port2],
  } as unknown as MessageEvent);
  const second = new MessageChannel();
  second.port1.start();
  messageListener({
    data: {
      type: 'rhwp-connect', version: 1, sessionId: 'second',
      capabilities: ['transferable-array-buffer'],
    },
    source: parentWindow, origin: 'https://other.example', ports: [second.port2],
  } as unknown as MessageEvent);
  messageListener({
    data: { type: 'rhwp-request', id: 7, method: 'pageCount', params: {} },
    source: parentWindow, origin: 'https://host.example', ports: [],
  } as unknown as MessageEvent);
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(pageCountCalls, 0);
  cleanup();
  first.port1.close();
  second.port1.close();
});

test('embed runtime은 지원하지 않는 version에 구조화된 협상 오류를 반환한다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) { messageListener = listener; },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const handlers = {} as EmbedRpcHandlers;
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers,
  });
  const channel = new MessageChannel();
  const response = new Promise<unknown>((resolve) => {
    channel.port1.onmessage = ({ data }) => resolve(data);
    channel.port1.start();
  });

  messageListener({
    data: {
      type: 'rhwp-connect', version: 2, sessionId: 'session-v2',
      capabilities: ['transferable-array-buffer'],
    },
    source: parentWindow,
    origin: 'https://host.example',
    ports: [channel.port2],
  } as unknown as MessageEvent);

  assert.deepEqual(await response, {
    type: 'rhwp-connect-error',
    version: 1,
    sessionId: 'session-v2',
    error: {
      code: 'UNSUPPORTED_VERSION',
      message: '지원하지 않는 embed protocol version: 2',
      supportedVersions: [1],
    },
  });
  cleanup();
  channel.port1.close();
});

test('embed runtime은 거부되거나 정리된 모든 transferred port의 소유권을 해제한다', () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) { messageListener = listener; },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const port = () => ({
    onmessage: null,
    closed: false,
    start() {},
    postMessage() {},
    close() { this.closed = true; },
  });
  const rejected = port();
  const malformed = port();
  const bound = port();
  const foreign = port();
  const foreignSource = port();
  const nonConnect = port();
  const surplus = port();
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
  });

  messageListener({
    data: { type: 'rhwp-connect', version: 2, sessionId: 'bad', capabilities: [] },
    source: parentWindow, origin: 'https://host.example', ports: [rejected],
  } as unknown as MessageEvent);
  messageListener({
    data: { type: 'rhwp-connect', version: 1, sessionId: '', capabilities: [] },
    source: parentWindow, origin: 'https://host.example', ports: [malformed],
  } as unknown as MessageEvent);
  messageListener({
    data: {
      type: 'rhwp-connect', version: 1, sessionId: 'bound',
      capabilities: ['transferable-array-buffer'],
    },
    source: parentWindow, origin: 'https://host.example', ports: [bound],
  } as unknown as MessageEvent);
  messageListener({
    data: {
      type: 'rhwp-connect', version: 1, sessionId: 'foreign',
      capabilities: ['transferable-array-buffer'],
    },
    source: parentWindow, origin: 'https://other.example', ports: [foreign],
  } as unknown as MessageEvent);
  messageListener({
    data: {
      type: 'rhwp-connect', version: 1, sessionId: 'forged',
      capabilities: ['transferable-array-buffer'],
    },
    source: {}, origin: 'https://host.example', ports: [foreignSource],
  } as unknown as MessageEvent);
  messageListener({
    data: { type: 'rhwp-request', id: 9, method: 'ready' },
    source: parentWindow, origin: 'https://host.example', ports: [nonConnect],
  } as unknown as MessageEvent);
  messageListener({
    data: {
      type: 'rhwp-connect', version: 1, sessionId: 'surplus',
      capabilities: ['transferable-array-buffer'],
    },
    source: parentWindow, origin: 'https://host.example', ports: [port(), surplus],
  } as unknown as MessageEvent);

  assert.equal(rejected.closed, true);
  assert.equal(malformed.closed, true);
  assert.equal(foreign.closed, true);
  assert.equal(foreignSource.closed, true);
  assert.equal(nonConnect.closed, true);
  assert.equal(surplus.closed, true);
  assert.notEqual(bound.onmessage, null);
  cleanup();
  assert.equal(bound.closed, true);
  assert.equal(bound.onmessage, null);
});

test('embed router는 suppressDialogs 파라미터를 핸들러로 전달한다 (기본 false)', async () => {
  const calls: Array<{ skipUnsavedGuard: boolean; suppressDialogs: boolean }> = [];
  const handlers: EmbedRpcHandlers = {
    ready: async () => true,
    loadFile: async (_data, _fileName, skipUnsavedGuard, suppressDialogs) => {
      calls.push({ skipUnsavedGuard, suppressDialogs });
      return { pageCount: 1 };
    },
    pageCount: async () => 1,
    getRendererDiagnostics: async () => { throw new Error('unused'); },
    getPageSvg: async () => '<svg/>',
    exportHwp: async () => new Uint8Array(),
    exportHwpx: async () => new Uint8Array(),
    exportHml: async () => new Uint8Array(),
    getHmlSaveState: async () => ({ sourceFormat: 'hml', hmlSavable: true, blockers: [] }),
    exportHwpVerify: async () => ({}),
    notifySaved: async () => ({ ok: true as const, wasDirty: false }),
  };

  await routeEmbedRequest('loadFile', { data: new Uint8Array([1]) }, handlers);
  await routeEmbedRequest(
    'loadFile',
    { data: new Uint8Array([1]), skipUnsavedGuard: true, suppressDialogs: true },
    handlers,
  );

  assert.deepEqual(calls, [
    { skipUnsavedGuard: false, suppressDialogs: false },
    { skipUnsavedGuard: true, suppressDialogs: true },
  ]);
});

test('embed router는 notifySaved fileName을 정규화해 핸들러로 전달한다 (#2660)', async () => {
  const received: Array<string | undefined> = [];
  const handlers = {
    notifySaved: async (fileName?: string) => {
      received.push(fileName);
      return { ok: true as const, wasDirty: true };
    },
  } as EmbedRpcHandlers;

  assert.deepEqual(
    await routeEmbedRequest('notifySaved', {}, handlers),
    { ok: true, wasDirty: true },
  );
  await routeEmbedRequest('notifySaved', { fileName: 'a.hwp' }, handlers);
  // 비문자열/빈 문자열 fileName은 undefined로 정규화한다
  await routeEmbedRequest('notifySaved', { fileName: 123 }, handlers);
  await routeEmbedRequest('notifySaved', { fileName: '' }, handlers);

  assert.deepEqual(received, [undefined, 'a.hwp', undefined, undefined]);
});

test('trustedAppHandshakeFromLocation는 커스텀 스킴 페이지에서만 nonce를 준다', () => {
  const nonce = 'a'.repeat(32);
  assert.deepEqual(
    trustedAppHandshakeFromLocation({ protocol: 'tauri:', hash: `#rhwp-trusted=${nonce}` }),
    { nonce },
  );
  // 기존 fragment 뒤에 & 로 이어 붙은 SDK nonce도 찾는다
  assert.deepEqual(
    trustedAppHandshakeFromLocation({
      protocol: 'tauri:',
      hash: `#renderer=canvaskit&rhwp-trusted=${nonce}`,
    }),
    { nonce },
  );
  assert.equal(trustedAppHandshakeFromLocation({ protocol: 'tauri:', hash: '' }), null);
  assert.equal(trustedAppHandshakeFromLocation({ protocol: 'tauri:', hash: '#other=1' }), null);
  assert.equal(
    trustedAppHandshakeFromLocation({ protocol: 'tauri:', hash: '#rhwp-trusted=too-short' }),
    null,
  );
  assert.equal(
    trustedAppHandshakeFromLocation({ protocol: 'tauri:', hash: `#rhwp-trusted=${'a'.repeat(129)}` }),
    null,
  );
  // http(s) 페이지는 origin 문자열 검증이 가능하므로 trusted handshake를 만들지 않는다
  assert.equal(
    trustedAppHandshakeFromLocation({ protocol: 'https:', hash: `#rhwp-trusted=${nonce}` }),
    null,
  );
  assert.equal(
    trustedAppHandshakeFromLocation({ protocol: 'http:', hash: `#rhwp-trusted=${nonce}` }),
    null,
  );
});

function rejectedPortSpy() {
  return {
    onmessage: null,
    closed: false,
    messages: [] as unknown[],
    start() {},
    postMessage(message: unknown) { this.messages.push(message); },
    close() { this.closed = true; },
  };
}

test('embed runtime은 trusted 옵션이 없으면 "null" origin connect를 거부한다', () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  let readyCalls = 0;
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {
      ready: async () => { readyCalls += 1; return true; },
    } as EmbedRpcHandlers,
  });
  const connectPort = rejectedPortSpy();

  try {
    // WKWebView 의 tauri://localhost 처럼 origin 직렬화가 "null"인 부모 — 기본 동작은 거부다.
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'null-origin-default',
        capabilities: ['transferable-array-buffer'],
      },
      source: parentWindow,
      origin: 'null',
      ports: [connectPort],
    } as unknown as MessageEvent);

    assert.equal(connectPort.closed, true);
    assert.deepEqual(connectPort.messages, []);
    assert.equal(readyCalls, 0);
  } finally {
    cleanup();
  }
});

test('embed runtime은 trusted-app nonce handshake로 "null" origin 직계 부모를 받는다', async () => {
  const nonce = 'c'.repeat(32);
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const handlers: EmbedRpcHandlers = {
    pageCount: async () => 7,
  };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers,
    trustedAppOrigin: { nonce },
  });
  const channel = new MessageChannel();
  const messages: unknown[] = [];
  const received = new Promise<void>((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      messages.push(data);
      if (data.type === 'rhwp-connected') {
        channel.port1.postMessage({
          type: 'rhwp-request', version: 1, sessionId: 'trusted-app',
          id: 4, method: 'pageCount', params: {},
        });
      } else {
        resolve();
      }
    };
  });
  channel.port1.start();

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'trusted-app',
        capabilities: ['transferable-array-buffer'], nonce,
      },
      source: parentWindow,
      origin: 'null',
      ports: [channel.port2],
    } as unknown as MessageEvent);
    await received;

    // nonce 되돌림이 포함된 rhwp-connected 와 port 위의 요청 응답까지 온전히 동작한다
    assert.deepEqual(messages, [
      {
        type: 'rhwp-connected', version: 1, sessionId: 'trusted-app',
        capabilities: EMBED_CAPABILITIES.filter(capability => !['password-save-v1', 'agent-tools-v1'].includes(capability)), nonce,
      },
      { type: 'rhwp-response', version: 1, sessionId: 'trusted-app', id: 4, result: 7 },
    ]);
  } finally {
    cleanup();
    channel.port1.close();
  }
});

test('embed runtime은 trusted-app 모드에서 틀린 nonce를 거부한다', () => {
  const trustedNonce = 'a'.repeat(32);
  let messageListener: (event: MessageEvent) => void = () => {};
  let readyCalls = 0;
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {
      ready: async () => { readyCalls += 1; return true; },
    } as EmbedRpcHandlers,
    trustedAppOrigin: { nonce: trustedNonce },
  });

  try {
    const wrongNoncePort = rejectedPortSpy();
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'wrong-nonce',
        capabilities: ['transferable-array-buffer'], nonce: 'b'.repeat(32),
      },
      source: parentWindow,
      origin: 'null',
      ports: [wrongNoncePort],
    } as unknown as MessageEvent);
    assert.equal(wrongNoncePort.closed, true);
    assert.deepEqual(wrongNoncePort.messages, []);

    // nonce를 맞게 실어 보내도 connect가 아니면 trusted 문이 열리지 않는다
    messageListener({
      data: {
        type: 'rhwp-request', version: 1, sessionId: 'not-a-connect',
        id: 1, method: 'ready', params: {}, nonce: trustedNonce,
      },
      source: parentWindow,
      origin: 'null',
      ports: [],
    } as unknown as MessageEvent);
    assert.equal(readyCalls, 0);
  } finally {
    cleanup();
  }
});

test('embed runtime은 trusted-app 모드에서 직계 부모가 아닌 source를 거부한다', async () => {
  const trustedNonce = 'a'.repeat(32);
  let messageListener: (event: MessageEvent) => void = () => {};
  let responses = 0;
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const siblingWindow = { postMessage() { responses += 1; } };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
    trustedAppOrigin: { nonce: trustedNonce },
  });
  const siblingPort = rejectedPortSpy();

  try {
    // nonce와 origin은 맞지만 sender가 studio의 직계 부모가 아니다
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'sibling-forge',
        capabilities: ['transferable-array-buffer'], nonce: trustedNonce,
      },
      source: siblingWindow,
      origin: 'null',
      ports: [siblingPort],
    } as unknown as MessageEvent);
    assert.equal(siblingPort.closed, true);
    assert.deepEqual(siblingPort.messages, []);
    assert.equal(responses, 0);

    // 직계 부모의 정상 connect는 계속 받는다 — 거부가 연결 자체를 망가뜨리지 않는다
    const channel = new MessageChannel();
    const connected = new Promise<unknown>((resolve) => {
      channel.port1.onmessage = ({ data }) => resolve(data);
      channel.port1.start();
    });
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'parent-ok',
        capabilities: ['transferable-array-buffer'], nonce: trustedNonce,
      },
      source: parentWindow,
      origin: 'null',
      ports: [channel.port2],
    } as unknown as MessageEvent);
    assert.deepEqual(await connected, {
      type: 'rhwp-connected', version: 1, sessionId: 'parent-ok',
      capabilities: EMBED_CAPABILITIES.filter(capability => !['password-save-v1', 'agent-tools-v1'].includes(capability)), nonce: trustedNonce,
    });
    channel.port1.close();
  } finally {
    cleanup();
  }
});

test('embed runtime은 http(s) connect에 온 nonce를 rhwp-connected로 되돌린다', async () => {
  const nonce = 'd'.repeat(32);
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
  });
  const channel = new MessageChannel();
  const connected = new Promise<unknown>((resolve) => {
    channel.port1.onmessage = ({ data }) => resolve(data);
    channel.port1.start();
  });

  try {
    // http(s) 페이지는 origin 검증이 경계다 — 온 nonce는 검증 없이 되돌림만 한다
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'https-echo',
        capabilities: ['transferable-array-buffer'], nonce,
      },
      source: parentWindow,
      origin: 'https://host.example',
      ports: [channel.port2],
    } as unknown as MessageEvent);
    assert.deepEqual(await connected, {
      type: 'rhwp-connected', version: 1, sessionId: 'https-echo',
      capabilities: EMBED_CAPABILITIES.filter(capability => !['password-save-v1', 'agent-tools-v1'].includes(capability)), nonce,
    });
  } finally {
    cleanup();
    channel.port1.close();
  }
});
