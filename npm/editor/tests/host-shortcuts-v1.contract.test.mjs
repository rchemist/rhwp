import test from 'node:test';
import assert from 'node:assert/strict';

import { RhwpEditor } from '../index.js';
import { EditorTransport } from '../transport.js';

function editorHarness(capabilities = ['host-shortcut-v1']) {
  const listeners = new Map();
  const transport = {
    request() { return Promise.resolve(undefined); },
    supports(capability) { return capabilities.includes(capability); },
    on(event, listener) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
    destroy() {},
  };
  return {
    editor: new RhwpEditor({ remove() {} }, transport),
    emit(event, payload) { listeners.get(event)?.(payload); },
    listeners,
  };
}

const pressed = { schemaVersion: 1, commandId: 'file:save' };

test('호스트 단축키 이벤트는 capability와 strict payload를 사용한다', () => {
  const { editor, emit, listeners } = editorHarness();
  const received = [];
  const off = editor.onHostShortcut((event) => received.push(event));
  emit('hostShortcut', pressed);
  // 잘못된 payload 는 버린다.
  emit('hostShortcut', { ...pressed, extra: 1 });
  emit('hostShortcut', { schemaVersion: 2, commandId: 'file:save' });
  emit('hostShortcut', { schemaVersion: 1, commandId: '' });
  emit('hostShortcut', { schemaVersion: 1, commandId: 'x'.repeat(129) });
  emit('hostShortcut', { schemaVersion: 1, commandId: 7 });
  emit('hostShortcut', null);
  assert.deepEqual(received, [pressed]);
  off();
  assert.equal(listeners.has('hostShortcut'), false);

  const unsupported = editorHarness([]).editor;
  assert.throws(
    () => unsupported.onHostShortcut(() => {}),
    (error) => error.code === 'CAPABILITY_UNSUPPORTED',
  );
});

test('호스트 단축키는 모든 listener에 전달하고 마지막 해지에서 구독을 푼다', () => {
  const { editor, emit, listeners } = editorHarness();
  const first = [];
  const second = [];
  const offFirst = editor.onHostShortcut((event) => first.push(event.commandId));
  const offSecond = editor.onHostShortcut((event) => {
    second.push(event.commandId);
    throw new Error('listener 오류는 다른 listener를 막지 않는다');
  });
  emit('hostShortcut', pressed);
  assert.deepEqual(first, ['file:save']);
  assert.deepEqual(second, ['file:save']);
  offFirst();
  assert.equal(listeners.has('hostShortcut'), true);
  offSecond();
  assert.equal(listeners.has('hostShortcut'), false);
});

test('hostShortcuts 옵션은 capability 협상과 connect 메시지로 선언된다', async () => {
  let connectMessage;
  let server;
  const contentWindow = {
    postMessage(message, _targetOrigin, ports) {
      if (message?.type !== 'rhwp-connect') return;
      connectMessage = message;
      server = ports[0];
      server.start();
      server.postMessage({
        type: 'rhwp-connected', version: 1, sessionId: message.sessionId,
        capabilities: ['transferable-array-buffer', 'host-shortcut-v1'],
      });
    },
  };
  const windowStub = { addEventListener() {}, removeEventListener() {} };
  const transport = new EditorTransport(
    { contentWindow },
    'https://studio.example/app',
    { window: windowStub, hostShortcuts: ['file:save', 'file:save', 'automation.execute'] },
  );
  await transport.connect();
  assert.equal(transport.supports('host-shortcut-v1'), true);
  // 중복과 allowlist 밖 값은 정규화에서 버려진다.
  assert.deepEqual(connectMessage.hostShortcuts, ['file:save']);
  assert.ok(connectMessage.capabilities.includes('host-shortcut-v1'));
  transport.destroy();
  server.close();

  // 잘못된 옵션은 connect 전에 거절한다.
  assert.throws(
    () => new EditorTransport({ contentWindow }, 'https://studio.example/app', {
      window: windowStub,
      hostShortcuts: 'file:save',
    }),
    /hostShortcuts must be an array/,
  );
  assert.throws(
    () => new EditorTransport({ contentWindow }, 'https://studio.example/app', {
      window: windowStub,
      hostShortcuts: [7],
    }),
    /hostShortcuts entries must be strings/,
  );
  // allowlist 밖 선언만 있으면 capability 자체를 협상하지 않는다.
  const gated = new EditorTransport({ contentWindow }, 'https://studio.example/app', {
    window: windowStub,
    hostShortcuts: ['view:zoom-100'],
  });
  assert.equal(gated._capabilities.includes('host-shortcut-v1'), false);
  gated.destroy();
});

test('EditorTransport는 협상한 이벤트만 전달한다', async () => {
  let server;
  const contentWindow = {
    postMessage(message, _targetOrigin, ports) {
      server = ports[0];
      server.start();
      server.postMessage({
        type: 'rhwp-connected', version: 1, sessionId: message.sessionId,
        // 스튜디오가 호스트 단축키만 광고한다 — contentChanged 는 버려야 한다.
        capabilities: ['transferable-array-buffer', 'host-shortcut-v1'],
      });
      queueMicrotask(() => {
        for (const [event, payload] of [
          ['contentChanged', { changeSeq: 1 }],
          ['hostShortcut', { schemaVersion: 1, commandId: 'file:save' }],
          ['unknownEvent', { x: 1 }],
        ]) {
          server.postMessage({
            type: 'rhwp-event', version: 1, sessionId: message.sessionId, event, payload,
          });
        }
      });
    },
  };
  const transport = new EditorTransport(
    { contentWindow },
    'https://studio.example/app',
    { window: { addEventListener() {}, removeEventListener() {} } },
  );
  const received = [];
  for (const event of ['contentChanged', 'hostShortcut', 'unknownEvent']) {
    transport.on(event, (payload) => received.push([event, payload]));
  }
  await transport.connect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(received, [['hostShortcut', { schemaVersion: 1, commandId: 'file:save' }]]);
  transport.destroy();
  server.close();
});
