import test from 'node:test';
import assert from 'node:assert/strict';

import { RhwpEditor } from '../index.js';
import { validateFormatChangedEvent, validateFormatState } from '../document-agent-contract.js';

function editorHarness({ capabilities = ['format-state-v1'], formatState } = {}) {
  const listeners = new Map();
  const state = formatState ?? {
    schemaVersion: 1,
    hasDocument: true,
    bold: true,
    italic: false,
    underline: false,
    strikethrough: false,
    styleName: '바탕글',
    fontFamily: '나눔명조',
    fontSizePt: 10,
    textColor: '#000000',
    highlightColor: null,
    align: 'justify',
    lineSpacing: 160,
    bullet: false,
    numbering: false,
  };
  const transport = {
    request(method) {
      if (method === 'automation.formatState') return Promise.resolve(state);
      return Promise.resolve(undefined);
    },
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

const changed = {
  schemaVersion: 1,
  state: {
    schemaVersion: 1,
    hasDocument: true,
    bold: false,
    italic: true,
    underline: false,
    strikethrough: false,
    styleName: null,
    fontFamily: null,
    fontSizePt: null,
    textColor: null,
    highlightColor: null,
    align: 'left',
    lineSpacing: null,
    bullet: true,
    numbering: false,
  },
};

test('서식 상태 조회는 capability와 strict payload를 사용한다', async () => {
  const { editor } = editorHarness();
  const state = await editor.getFormatState();
  assert.equal(state.bold, true);
  assert.equal(state.styleName, '바탕글');
  assert.equal(state.fontFamily, '나눔명조');
  assert.equal(state.fontSizePt, 10);
  assert.equal(state.align, 'justify');

  const unsupported = editorHarness({ capabilities: [] }).editor;
  await assert.rejects(
    () => unsupported.getFormatState(),
    (error) => error.code === 'CAPABILITY_UNSUPPORTED',
  );
  assert.throws(
    () => unsupported.onFormatChanged(() => {}),
    (error) => error.code === 'CAPABILITY_UNSUPPORTED',
  );
});

test('서식 상태 검증은 모양이 어긋나면 버린다', () => {
  assert.deepEqual(validateFormatState({ ...changed.state }), changed.state);
  assert.deepEqual(validateFormatChangedEvent(changed), changed);
  // 여분 키·버전·값 범위가 어긋나면 버린다.
  assert.throws(() => validateFormatState({ ...changed.state, extra: 1 }));
  assert.throws(() => validateFormatState({ ...changed.state, schemaVersion: 2 }));
  assert.throws(() => validateFormatState({ ...changed.state, bold: 1 }));
  assert.throws(() => validateFormatState({ ...changed.state, align: 'middle' }));
  assert.throws(() => validateFormatState({ ...changed.state, textColor: 'red' }));
  assert.throws(() => validateFormatState({ ...changed.state, fontSizePt: NaN }));
  assert.throws(() => validateFormatChangedEvent({ ...changed, extra: 1 }));
  assert.throws(() => validateFormatChangedEvent(null));
});

test('서식 변경 이벤트는 모든 listener에 전달하고 마지막 해지에서 구독을 푼다', () => {
  const { editor, emit, listeners } = editorHarness();
  const first = [];
  const second = [];
  const offFirst = editor.onFormatChanged((event) => first.push(event.state.italic));
  const offSecond = editor.onFormatChanged((event) => {
    second.push(event.state.bullet);
    throw new Error('listener 오류는 다른 listener를 막지 않는다');
  });
  emit('formatChanged', changed);
  // 잘못된 payload 는 버린다.
  emit('formatChanged', { ...changed, extra: 1 });
  emit('formatChanged', { schemaVersion: 2, state: changed.state });
  emit('formatChanged', { schemaVersion: 1, state: { ...changed.state, align: 'middle' } });
  emit('formatChanged', null);
  assert.deepEqual(first, [true]);
  assert.deepEqual(second, [true]);
  offFirst();
  assert.equal(listeners.has('formatChanged'), true);
  offSecond();
  assert.equal(listeners.has('formatChanged'), false);
});

test('문서가 없으면 hasDocument=false로 온다', async () => {
  const empty = {
    schemaVersion: 1,
    hasDocument: false,
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    styleName: null,
    fontFamily: null,
    fontSizePt: null,
    textColor: null,
    highlightColor: null,
    align: null,
    lineSpacing: null,
    bullet: false,
    numbering: false,
  };
  const { editor } = editorHarness({ formatState: empty });
  const state = await editor.getFormatState();
  assert.equal(state.hasDocument, false);
  assert.equal(state.fontFamily, null);
});
