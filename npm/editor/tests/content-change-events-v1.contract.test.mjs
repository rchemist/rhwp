import test from 'node:test';
import assert from 'node:assert/strict';

import { RhwpEditor } from '../index.js';
import { validateContentChangedEvent } from '../document-agent-contract.js';

function editorHarness(capabilities = ['content-change-events-v1']) {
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

const edited = {
  schemaVersion: 1, reason: 'user-edit', documentEpoch: 3, changeSeq: 4, dirty: true,
};

test('콘텐츠 변경 이벤트는 capability와 strict v1 payload를 사용한다', () => {
  const { editor, emit, listeners } = editorHarness();
  const received = [];
  const off = editor.onContentChanged((event) => received.push(event));
  emit('contentChanged', edited);
  emit('contentChanged', { schemaVersion: 1, reason: 'host-save', documentEpoch: 3, changeSeq: 4, dirty: false });
  // 잘못된 payload 는 버린다.
  emit('contentChanged', { ...edited, extra: 1 });
  emit('contentChanged', { schemaVersion: 2, reason: 'user-edit' });
  emit('contentChanged', { ...edited, reason: 'document-mutated' });
  emit('contentChanged', { ...edited, documentEpoch: 0 });
  emit('contentChanged', { ...edited, changeSeq: -1 });
  emit('contentChanged', { ...edited, dirty: 'yes' });
  emit('contentChanged', null);
  assert.deepEqual(received, [
    edited,
    { schemaVersion: 1, reason: 'host-save', documentEpoch: 3, changeSeq: 4, dirty: false },
  ]);
  off();
  assert.equal(listeners.has('contentChanged'), false);

  const unsupported = editorHarness([]).editor;
  assert.throws(
    () => unsupported.onContentChanged(() => {}),
    (error) => error.code === 'CAPABILITY_UNSUPPORTED',
  );
});

test('validateContentChangedEvent는 네 사유만 받는다', () => {
  for (const reason of ['user-edit', 'agent-edit', 'host-save', 'document-load']) {
    assert.equal(
      validateContentChangedEvent({ ...edited, reason }).reason,
      reason,
    );
  }
  for (const bad of ['agent_apply', 'document-mutated', '', undefined]) {
    assert.throws(() => validateContentChangedEvent({ ...edited, reason: bad }), TypeError);
  }
});

test('콘텐츠 변경은 같은 문서의 반복도 전달하고 구 문서의 늦은 이벤트만 버린다', async () => {
  const { editor, emit } = editorHarness();
  const received = [];
  editor.onContentChanged((event) => received.push([event.reason, event.documentEpoch, event.changeSeq]));
  emit('contentChanged', edited); // epoch 3, seq 4
  // 같은 문서에서 changeSeq 가 그대로인 반복(예: 대화상자 dirty 전이)도 유효하다.
  emit('contentChanged', { ...edited, changeSeq: 4, reason: 'host-save' });
  emit('contentChanged', { ...edited, changeSeq: 5 });
  // 구 문서의 늦게 도착한 이벤트는 버린다.
  emit('contentChanged', { ...edited, documentEpoch: 2, changeSeq: 99 });
  // loadFile 후에는 신선도 기억이 리셋된다 — 낮은 epoch 도 다시 전달한다.
  await editor.loadFile(new ArrayBuffer(0), 'doc.hwp');
  emit('contentChanged', { ...edited, documentEpoch: 2, changeSeq: 1 });
  assert.deepEqual(received, [
    ['user-edit', 3, 4],
    ['host-save', 3, 4],
    ['user-edit', 3, 5],
    ['user-edit', 2, 1],
  ]);
});

test('콘텐츠 변경은 모든 listener에 전달하고 destroy에서 구독을 푼다', () => {
  const { editor, emit, listeners } = editorHarness();
  const first = [];
  const second = [];
  const offFirst = editor.onContentChanged((event) => first.push(event.reason));
  editor.onContentChanged((event) => {
    second.push(event.reason);
    throw new Error('listener 오류는 다른 listener를 막지 않는다');
  });
  emit('contentChanged', edited);
  assert.deepEqual(first, ['user-edit']);
  assert.deepEqual(second, ['user-edit']);
  offFirst();
  assert.equal(listeners.has('contentChanged'), true);
  emit('contentChanged', edited);
  editor.destroy();
  assert.equal(listeners.has('contentChanged'), false);
  assert.doesNotThrow(() => emit('contentChanged', edited));
});
