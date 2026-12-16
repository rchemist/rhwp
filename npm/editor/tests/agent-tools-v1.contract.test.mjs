import test from 'node:test';
import assert from 'node:assert/strict';

import { RhwpEditor } from '../index.js';
import { validateAgentToolCall } from '../agent-tools-contract.js';

const TOOL = { name: 'search_text', description: 'Find text.', inputSchema: { type: 'object' }, kind: 'read' };
const RESULT = {
  schemaVersion: 1, ok: true, content: '<document_content id="a">\n{}\n</document_content id="a">',
  isError: false, applied: false, documentEpoch: 2, changeSeqBefore: 3, changeSeqAfter: 3,
};

function editorHarness({ capabilities = ['agent-tools-v1'], list = [TOOL], result = RESULT } = {}) {
  const requests = [];
  const transport = {
    request(method, params) {
      requests.push({ method, params });
      return Promise.resolve(method === 'agentTools.list' ? list : result);
    },
    supports(capability) { return capabilities.includes(capability); },
    on() { return () => {}; },
    destroy() {},
  };
  return { editor: new RhwpEditor({ remove() {} }, transport), requests };
}

test('도구 목록과 호출은 RPC 모양을 그대로 싣는다', async () => {
  const { editor, requests } = editorHarness();
  assert.deepEqual(await editor.agentTools.list(), [TOOL]);
  assert.deepEqual(await editor.agentTools.call('search_text', { query: '가' }), RESULT);
  await editor.agentTools.call('replace_text', { find: 'a', replace: 'b' }, {
    mode: 'propose', expectedDocumentEpoch: 2, expectedChangeSeq: 3, boundaryId: 'abc123',
  });
  await editor.agentTools.call('get_outline');
  assert.equal(requests[0].method, 'agentTools.list');
  assert.deepEqual(requests.slice(1), [
    { method: 'agentTools.call', params: { name: 'search_text', input: { query: '가' }, options: {} } },
    {
      method: 'agentTools.call',
      params: {
        name: 'replace_text', input: { find: 'a', replace: 'b' },
        options: { mode: 'propose', expectedDocumentEpoch: 2, expectedChangeSeq: 3, boundaryId: 'abc123' },
      },
    },
    { method: 'agentTools.call', params: { name: 'get_outline', input: {}, options: {} } },
  ]);
});

test('capability 가 없으면 요청하지 않고 실패한다', async () => {
  const { editor, requests } = editorHarness({ capabilities: [] });
  const unsupported = (error) => error.code === 'CAPABILITY_UNSUPPORTED';
  await assert.rejects(editor.agentTools.list(), unsupported);
  await assert.rejects(editor.agentTools.call('search_text', {}), unsupported);
  assert.equal(requests.length, 0);
});

test('어긋난 인자와 응답은 거절한다', async () => {
  const { editor, requests } = editorHarness();
  for (const options of [{ mode: 'force' }, { expectedChangeSeq: -1 }, { expectedDocumentEpoch: 1.5 }, { boundaryId: 'a"><x' }, { extra: 1 }]) {
    await assert.rejects(editor.agentTools.call('search_text', {}, options), (e) => e.code === 'INVALID_COMMAND');
  }
  assert.throws(() => validateAgentToolCall('', {}), (e) => e.code === 'INVALID_COMMAND');
  assert.equal(requests.length, 0);

  const invalid = (e) => e.code === 'INVALID_RESPONSE';
  await assert.rejects(editorHarness({ list: [{ ...TOOL, kind: 'other' }] }).editor.agentTools.list(), invalid);
  await assert.rejects(editorHarness({ result: { ...RESULT, code: 'OOPS' } }).editor.agentTools.call('x'), invalid);
  await assert.rejects(editorHarness({ result: { ...RESULT, applied: 1 } }).editor.agentTools.call('x'), invalid);
  const { documentEpoch, ...withoutEpoch } = RESULT;
  await assert.rejects(editorHarness({ result: withoutEpoch }).editor.agentTools.call('x'), invalid);
});
