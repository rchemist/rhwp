import test from 'node:test';
import assert from 'node:assert/strict';

import { RhwpEditor } from '../index.js';
import { validatePageChangedEvent } from '../document-agent-contract.js';

function editorHarness({ capabilities = ['page-nav-v1'], gotoResult = { moved: true } } = {}) {
  const listeners = new Map();
  const requests = [];
  const transport = {
    request(method, params) {
      requests.push({ method, params });
      if (method === 'automation.gotoPage') return Promise.resolve(gotoResult);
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
    requests,
  };
}

test('쪽 이동은 capability와 0부터 세는 쪽 번호를 쓴다', async () => {
  const { editor, requests } = editorHarness();
  assert.deepEqual(await editor.gotoPage(3), { moved: true });
  assert.deepEqual(requests.at(-1), { method: 'automation.gotoPage', params: { page: 3 } });

  await assert.rejects(() => editor.gotoPage(-1), TypeError);
  await assert.rejects(() => editor.gotoPage(1.5), TypeError);

  const unsupported = editorHarness({ capabilities: [] }).editor;
  await assert.rejects(
    () => unsupported.gotoPage(0),
    (error) => error.code === 'CAPABILITY_UNSUPPORTED',
  );

  const odd = editorHarness({ gotoResult: { moved: 'yes' } }).editor;
  await assert.rejects(() => odd.gotoPage(0), (error) => error.code === 'INVALID_RESPONSE');
});

test('보이는 쪽 변경은 검증한 이벤트만 넘기고, 마지막 구독 해지에 끊는다', () => {
  const { editor, emit, listeners } = editorHarness();
  const seen = [];
  const off = editor.onPageChanged((event) => seen.push(event));
  emit('pageChanged', { schemaVersion: 1, page: 2, pageCount: 71 });
  emit('pageChanged', { schemaVersion: 1, page: -1, pageCount: 71 });
  emit('pageChanged', { schemaVersion: 1, page: 2, pageCount: 71, extra: true });
  assert.deepEqual(seen, [{ schemaVersion: 1, page: 2, pageCount: 71 }]);
  off();
  assert.equal(listeners.has('pageChanged'), false);
});

test('이벤트 검증은 정수가 아닌 쪽을 거절한다', () => {
  assert.throws(() => validatePageChangedEvent({ schemaVersion: 1, page: 0.5, pageCount: 1 }));
  assert.throws(() => validatePageChangedEvent({ schemaVersion: 2, page: 0, pageCount: 1 }));
  assert.deepEqual(
    validatePageChangedEvent({ schemaVersion: 1, page: 0, pageCount: 0 }),
    { schemaVersion: 1, page: 0, pageCount: 0 },
  );
});
