import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EditorTransport,
  TRUSTED_NONCE_PARAM,
  trustedEmbedNonce,
  withTrustedNonceFragment,
} from '../transport.js';
import { createEditor } from '../index.js';

function fakeWindow() {
  let addCalls = 0;
  return {
    // trusted 모드의 계약은 "legacy message listener를 아예 등록하지 않는다"다 —
    // destroy() 의 removeEventListener 는 등록 여부와 무관하게 불리는 종전 동작이므로
    // add 호출만 센다.
    get listenerCount() { return addCalls; },
    addEventListener() { addCalls += 1; },
    removeEventListener() {},
  };
}

test('기본 모드 EditorTransport는 tauri:/file: studioUrl을 거부한다', () => {
  assert.throws(
    () => new EditorTransport(
      { contentWindow: {} },
      'tauri://localhost/studio/',
      { window: fakeWindow() },
    ),
    /studioUrl must use HTTP\(S\)/,
  );
  assert.throws(
    () => new EditorTransport(
      { contentWindow: {} },
      'file:///tmp/rhwp-studio/',
      { window: fakeWindow() },
    ),
    /studioUrl must use HTTP\(S\)/,
  );
});

test('trustedAppOrigin은 nonce 없이 쓸 수 없다', () => {
  assert.throws(
    () => new EditorTransport(
      { contentWindow: {} },
      'tauri://localhost/studio/',
      { window: fakeWindow(), trustedAppOrigin: true },
    ),
    /trustedNonce/,
  );
  assert.throws(
    () => new EditorTransport(
      { contentWindow: {} },
      'tauri://localhost/studio/',
      { window: fakeWindow(), trustedAppOrigin: true, trustedNonce: 'short' },
    ),
    /trustedNonce/,
  );
});

test('trustedAppOrigin은 file: 등 허용 목록 밖 스킴을 거부한다', () => {
  assert.throws(
    () => new EditorTransport(
      { contentWindow: {} },
      'file:///tmp/rhwp-studio/',
      { window: fakeWindow(), trustedAppOrigin: true, trustedNonce: trustedEmbedNonce() },
    ),
    /trustedAppOrigin requires a tauri:\/HTTP\(S\) studioUrl/,
  );
});

test('trustedEmbedNonce는 하이픈 없는 32 hex다', () => {
  const nonce = trustedEmbedNonce();
  assert.match(nonce, /^[0-9a-f]{32}$/);
  assert.notEqual(nonce, trustedEmbedNonce());
});

test('withTrustedNonceFragment는 기존 fragment를 지우지 않고 마커를 붙인다', () => {
  const nonce = trustedEmbedNonce();
  assert.equal(
    withTrustedNonceFragment('tauri://localhost/studio/', nonce),
    `tauri://localhost/studio/#${TRUSTED_NONCE_PARAM}=${nonce}`,
  );
  assert.equal(
    withTrustedNonceFragment('tauri://localhost/studio/#renderer=canvaskit', nonce),
    `tauri://localhost/studio/#renderer=canvaskit&${TRUSTED_NONCE_PARAM}=${nonce}`,
  );
});

function trustedServerHandshake({ echoNonce, sessionId: forcedSessionId } = {}) {
  let server;
  let sentMessage;
  let sentTargetOrigin;
  return {
    get server() { return server; },
    get sentMessage() { return sentMessage; },
    get sentTargetOrigin() { return sentTargetOrigin; },
    contentWindow: {
      postMessage(message, targetOrigin, ports) {
        sentMessage = message;
        sentTargetOrigin = targetOrigin;
        server = ports[0];
        server.onmessage = ({ data }) => {
          server.postMessage({
            type: 'rhwp-response', version: 1, sessionId: data.sessionId,
            id: data.id, result: { pageCount: 3 },
          });
        };
        server.start();
        const echo = { nonce: message.nonce, ...echoNonce };
        server.postMessage({
          type: 'rhwp-connected', version: 1,
          sessionId: forcedSessionId ?? message.sessionId,
          capabilities: ['transferable-array-buffer'],
          nonce: echo.nonce,
        });
      },
    },
  };
}

test('trustedAppOrigin 모드는 tauri:// studio를 nonce handshake로 연결한다', async () => {
  const nonce = trustedEmbedNonce();
  const fake = fakeWindow();
  const handshake = trustedServerHandshake();
  const transport = new EditorTransport(
    { contentWindow: handshake.contentWindow },
    'tauri://localhost/studio/',
    {
      window: fake,
      requestTimeoutMs: 1_000,
      handshakeTimeoutMs: 1_000,
      trustedAppOrigin: true,
      trustedNonce: nonce,
    },
  );

  try {
    await transport.connect();
    // origin 직렬화가 "null"인 스킴이라 targetOrigin 문자열 매칭을 쓸 수 없다 — '*'로
    // 보내고 studio 쪽이 event.source + nonce 로 받는다.
    assert.equal(handshake.sentTargetOrigin, '*');
    assert.equal(handshake.sentMessage.nonce, nonce);
    assert.equal(handshake.sentMessage.sessionId, transport._sessionId);
    assert.deepEqual(await transport.request('pageCount'), { pageCount: 3 });
    // trusted 모드는 legacy 폴백이 없다 — message listener를 아예 달지 않는다.
    assert.equal(fake.listenerCount, 0);
  } finally {
    transport.destroy();
    handshake.server?.close();
  }
});

test('trustedAppOrigin 모드는 nonce echo가 없거나 틀리면 handshake를 거절한다', async () => {
  const nonce = trustedEmbedNonce();
  const fake = fakeWindow();
  // nonce 없이 응답하는 studio — 세션 id는 올바르게 되돌린다(nonce 요구사항만 어긴다)
  const noEcho = trustedServerHandshake({ echoNonce: { nonce: undefined } });
  const noEchoTransport = new EditorTransport(
    { contentWindow: noEcho.contentWindow },
    'tauri://localhost/studio/',
    { window: fake, handshakeTimeoutMs: 30, trustedAppOrigin: true, trustedNonce: nonce },
  );
  await assert.rejects(
    noEchoTransport.connect(),
    /Trusted-app handshake timeout/,
  );
  noEchoTransport.destroy();
  noEcho.server?.close();

  const wrongEcho = trustedServerHandshake({ echoNonce: { nonce: 'f'.repeat(32) } });
  const wrongEchoTransport = new EditorTransport(
    { contentWindow: wrongEcho.contentWindow },
    'tauri://localhost/studio/',
    { window: fake, handshakeTimeoutMs: 30, trustedAppOrigin: true, trustedNonce: nonce },
  );
  await assert.rejects(
    wrongEchoTransport.connect(),
    /Trusted-app handshake timeout/,
  );
  wrongEchoTransport.destroy();
  wrongEcho.server?.close();

  // nonce echo는 맞지만 session이 다른 위조 응답도 받지 않는다
  const forgedSession = trustedServerHandshake({ sessionId: 'forged-session' });
  const forgedTransport = new EditorTransport(
    { contentWindow: forgedSession.contentWindow },
    'tauri://localhost/studio/',
    { window: fake, handshakeTimeoutMs: 30, trustedAppOrigin: true, trustedNonce: nonce },
  );
  await assert.rejects(
    forgedTransport.connect(),
    /Trusted-app handshake timeout/,
  );
  forgedTransport.destroy();
  forgedSession.server?.close();

  // 세 번 모두 legacy 폴백 listener를 달지 않았다
  assert.equal(fake.listenerCount, 0);
});

test('createEditor는 trustedAppOrigin에서 nonce fragment를 iframe src에 넣는다', async () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  let removed = false;
  const handshake = trustedServerHandshake();
  const iframe = {
    contentWindow: handshake.contentWindow,
    src: '',
    style: {},
    addEventListener(_type, listener) { queueMicrotask(listener); },
    remove() { removed = true; },
  };
  const container = { appendChild() {} };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = { createElement: () => iframe };

  try {
    const editor = await createEditor(
      container,
      { studioUrl: 'tauri://localhost/studio/', trustedAppOrigin: true },
    );
    assert.match(
      iframe.src,
      new RegExp(`^tauri://localhost/studio/#${TRUSTED_NONCE_PARAM}=[0-9a-f]{32}$`),
    );
    editor.destroy();
    assert.equal(removed, true);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

test('createEditor는 trustedAppOrigin에서 file: studioUrl을 iframe 없이 거부한다', async () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  let removed = false;
  const iframe = {
    contentWindow: { postMessage() { throw new Error('connect attempted'); } },
    style: {},
    addEventListener(_type, listener) { queueMicrotask(listener); },
    remove() { removed = true; },
  };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = { createElement: () => iframe };

  try {
    await assert.rejects(
      createEditor(
        { appendChild() {} },
        { studioUrl: 'file:///tmp/rhwp-studio/', trustedAppOrigin: true },
      ),
      /trustedAppOrigin requires/,
    );
    assert.equal(removed, true);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

test('hostShortcuts 선언은 studio URL에 chrome=embed를 얹는다(nonce fragment 보존)', async () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const handshake = trustedServerHandshake();
  const iframe = {
    contentWindow: handshake.contentWindow,
    src: '',
    style: {},
    addEventListener(_type, listener) { queueMicrotask(listener); },
    remove() {},
  };
  const container = { appendChild() {} };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = { createElement: () => iframe };

  try {
    const editor = await createEditor(
      container,
      {
        studioUrl: 'tauri://localhost/studio/',
        trustedAppOrigin: true,
        hostShortcuts: ['file:save', 'file:close'],
      },
    );
    assert.match(
      iframe.src,
      new RegExp(`^tauri://localhost/studio/\\?chrome=embed#${TRUSTED_NONCE_PARAM}=[0-9a-f]{32}$`),
    );
    editor.destroy();
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

test('호스트가 명시한 chrome 파라미터는 hostShortcuts 선언이 덮지 않는다', async () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const handshake = trustedServerHandshake();
  const iframe = {
    contentWindow: handshake.contentWindow,
    src: '',
    style: {},
    addEventListener(_type, listener) { queueMicrotask(listener); },
    remove() {},
  };
  const container = { appendChild() {} };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = { createElement: () => iframe };

  try {
    const editor = await createEditor(
      container,
      {
        studioUrl: 'tauri://localhost/studio/?chrome=full',
        trustedAppOrigin: true,
        hostShortcuts: ['file:save'],
      },
    );
    assert.match(iframe.src, /^tauri:\/\/localhost\/studio\/\?chrome=full#/);
    assert.doesNotMatch(iframe.src, /embed/);
    editor.destroy();
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

test('hostShortcuts 선언이 없으면 URL에 chrome 파라미터를 얹지 않는다', async () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const handshake = trustedServerHandshake();
  const iframe = {
    contentWindow: handshake.contentWindow,
    src: '',
    style: {},
    addEventListener(_type, listener) { queueMicrotask(listener); },
    remove() {},
  };
  const container = { appendChild() {} };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = { createElement: () => iframe };

  try {
    const editor = await createEditor(
      container,
      { studioUrl: 'tauri://localhost/studio/', trustedAppOrigin: true },
    );
    assert.match(
      iframe.src,
      new RegExp(`^tauri://localhost/studio/#${TRUSTED_NONCE_PARAM}=[0-9a-f]{32}$`),
    );
    editor.destroy();
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});
