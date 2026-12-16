// 관계형: embed agent-tools-v1 의 목록·호출·적용 모드·changeSeq·오류 코드를 실제 WASM 빈 문서로
// 검증한다. 내장 대화와 같은 도구 함수를 지나는지 보는 검사이며 실물 px 고정 검사가 아니다.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createAgentTools, type AgentToolsHost } from '../src/embed/agent-tools.ts';
import { AGENT_EDIT_APPLIED_EVENT, subscribeContentChangeEvents } from '../src/embed/content-events.ts';
import { routeEmbedRequest, type EmbedRpcHandlers } from '../src/embed/rpc-router.ts';
import { installEmbedRuntime } from '../src/embed/runtime.ts';
import { openBlankDocument, wasmAvailable } from './support/ai-wasm-doc.ts';

async function open() {
  const d = await openBlankDocument();
  d.doc.insertText(0, 0, 0, '사업명은 홈페이지 구축이다');
  let changeSeq = 0;
  let documentEpoch = 1;
  let loaded = true;
  const listeners = new Map<string, Array<(payload?: unknown) => void>>();
  const bus = {
    on(name: string, cb: (payload?: unknown) => void) {
      listeners.set(name, [...(listeners.get(name) ?? []), cb]);
      return () => listeners.set(name, listeners.get(name)!.filter((fn) => fn !== cb));
    },
  };
  const emit = (name: string, payload?: unknown) => { for (const cb of listeners.get(name) ?? []) cb(payload); };
  const events: string[] = [];
  subscribeContentChangeEvents(bus, {
    snapshot: () => ({ documentEpoch: 1, changeSeq, dirty: true }),
  }, (event) => events.push(`${event.reason}:${event.changeSeq}`), 5);
  const host = {
    read: d.host.read,
    transaction: (label: string, fn: (tx: unknown) => unknown) => {
      const result = d.host.transaction(label, fn as never);
      changeSeq += 1;
      // studio 의 편집 경로와 같은 사유 — 에이전트 적용이 따로 표시해야 agent-edit 가 된다.
      emit('document-mutated', 'input-handler-edit');
      return result;
    },
    getSelectionText: () => null,
    getCaret: () => null,
    selectTextRange: () => true,
    automation: { listCommands: () => [], isEnabled: () => false, execute: () => ({ ok: true }) },
  } as unknown as AgentToolsHost;
  const tools = createAgentTools({
    host,
    hasDocument: () => loaded,
    documentEpoch: () => documentEpoch,
    changeSeq: () => changeSeq,
    markAgentEdit: () => emit(AGENT_EDIT_APPLIED_EVENT),
  });
  return {
    d, tools, events,
    unload: () => { loaded = false; },
    reload: () => { documentEpoch += 1; changeSeq = 0; },
  };
}

const REPLACE = { find: '홈페이지', replace: '누리집' };
const skip = !wasmAvailable && 'pkg/ WASM 빌드가 없습니다';

test('agent-tools-v1', { skip }, async (t) => {
  await t.test('목록은 create_document·insert_picture 를 빼고 종류를 붙인다', async () => {
    const { tools } = await open();
    const list = tools.list();
    const names = list.map((tool) => tool.name);
    assert.ok(!names.includes('create_document') && !names.includes('insert_picture'));
    const kind = (name: string) => list.find((tool) => tool.name === name)?.kind;
    assert.equal(kind('search_text'), 'read');
    assert.equal(kind('insert_blocks'), 'write');
    assert.equal(kind('run_command'), 'command');
    for (const name of ['create_document', 'insert_picture']) {
      assert.equal((await tools.call(name, {})).code, 'UNKNOWN_TOOL');
    }
  });

  await t.test('읽기는 경계로 감싼 내용을 돌려주고 문서를 바꾸지 않는다', async () => {
    const { d, tools } = await open();
    const result = await tools.call('search_text', { query: '홈페이지' }, { boundaryId: 'b1', expectedChangeSeq: 99 });
    assert.equal(result.ok, true);
    assert.match(result.content, /^<document_content id="b1">\n[\s\S]*홈페이지[\s\S]*<\/document_content id="b1">$/);
    assert.equal(result.applied, false);
    assert.equal(d.transactions(), 0);
  });

  await t.test('apply 는 한 번 바꾸고 changeSeq 를 올리며 agent-edit 로 알린다', async () => {
    const { d, tools, events } = await open();
    const result = await tools.call('replace_text', REPLACE, { expectedChangeSeq: 0 });
    assert.deepEqual([result.ok, result.applied, result.changeSeqBefore, result.changeSeqAfter], [true, true, 0, 1]);
    assert.equal(result.proposal?.removed, '홈페이지');
    assert.match(result.content, /"applied":true/);
    assert.equal(d.paragraphs()[0].text, '사업명은 누리집 구축이다');
    assert.equal(d.transactions(), 1);
    assert.deepEqual(events, ['agent-edit:1']);
  });

  await t.test('insert_blocks 는 결과에 새 블록의 첫·마지막 문단을 싣는다', async () => {
    const { d, tools } = await open();
    const result = await tools.call('insert_blocks', { position: 'end', blocks: [
      { type: 'heading', level: 1, text: '개요' }, { type: 'paragraph', text: '본문' },
    ] });
    assert.equal(result.applied, true);
    assert.equal(d.transactions(), 1);
    assert.deepEqual(result.proposal?.location, { section: 0, paragraph: 1, position: 'end', endParagraph: 2 });
    assert.match(result.content, /"endParagraph":2/);
  });

  await t.test('propose 는 제안만 만든다', async () => {
    const { d, tools, events } = await open();
    const result = await tools.call('replace_text', REPLACE, { mode: 'propose' });
    assert.deepEqual([result.ok, result.applied, result.changeSeqAfter], [true, false, 0]);
    assert.equal(result.proposal?.inserted, '누리집');
    assert.equal(d.transactions(), 0);
    assert.deepEqual(events, []);
  });

  await t.test('어긋난 changeSeq·도구·입력·문서는 코드로 거절한다', async () => {
    const { d, tools, unload } = await open();
    const code = async (name: string, input: unknown, options = {}) => (await tools.call(name, input, options)).code;
    assert.equal(await code('replace_text', REPLACE, { expectedChangeSeq: 5 }), 'STALE');
    assert.equal(await code('no_such_tool', {}), 'UNKNOWN_TOOL');
    assert.equal(await code('replace_text', { find: 'x' }), 'INVALID_INPUT');
    assert.equal(await code('replace_text', { find: '없는 글', replace: 'y' }), 'REFUSED');
    assert.equal(await code('read_page_text', { page: 9 }), 'REFUSED');
    assert.equal(d.transactions(), 0);
    unload();
    assert.equal(await code('get_outline', {}), 'NO_DOCUMENT');
  });

  await t.test('다시 연 문서는 changeSeq 가 같아도 documentEpoch 로 거절한다', async () => {
    const { d, tools, reload } = await open();
    const read = await tools.call('get_document_info', {});
    assert.deepEqual([read.documentEpoch, read.changeSeqAfter], [1, 0]);
    reload();
    const stale = { expectedDocumentEpoch: read.documentEpoch, expectedChangeSeq: read.changeSeqAfter };
    const refused = await tools.call('replace_text', REPLACE, stale);
    assert.deepEqual([refused.code, refused.documentEpoch, refused.applied], ['STALE', 2, false]);
    assert.equal((await tools.call('select_text', { find: '홈페이지' }, stale)).code, 'STALE');
    assert.equal((await tools.call('search_text', { query: '홈페이지' }, stale)).ok, true, '읽기는 막지 않는다');
    assert.equal(d.transactions(), 0);
    assert.equal((await tools.call('replace_text', REPLACE, { expectedDocumentEpoch: 2, expectedChangeSeq: 0 })).applied, true);
  });

  await t.test('RPC 라우터는 호출 인자를 검사해 처리기에 넘긴다', async () => {
    const { tools } = await open();
    const handlers = { agentTools: { list: async () => tools.list(), call: tools.call } } as unknown as EmbedRpcHandlers;
    const listed = await routeEmbedRequest('agentTools.list', {}, handlers) as Array<{ name: string }>;
    assert.equal(listed.length, tools.list().length);
    const result = await routeEmbedRequest('agentTools.call', { name: 'get_document_info' }, handlers) as { ok: boolean };
    assert.equal(result.ok, true);
    await assert.rejects(routeEmbedRequest('agentTools.call', { name: 'x', extra: 1 }, handlers), /unknown field/);
    await assert.rejects(routeEmbedRequest('agentTools.call', { name: 'x', options: { mode: 'no' } }, handlers), /mode/);
  });
});

test('capability 는 처리기가 있을 때만 알리고, 협상 없는 호출은 거절한다', async (t) => {
  const connect = async (handlers: Partial<EmbedRpcHandlers>, client: string[]) => {
    const listeners = new Set<(event: unknown) => void>();
    const parentWindow = {};
    const hostWindow = {
      addEventListener: (_type: string, cb: (event: unknown) => void) => listeners.add(cb),
      removeEventListener: (_type: string, cb: (event: unknown) => void) => listeners.delete(cb),
    };
    const dispose = installEmbedRuntime({
      hostWindow: hostWindow as never, parentWindow: parentWindow as never, handlers: handlers as EmbedRpcHandlers,
    });
    const channel = new MessageChannel();
    t.after(() => { dispose(); channel.port1.close(); });
    const messages: Array<Record<string, any>> = [];
    let wake = () => {};
    channel.port1.onmessage = ({ data }) => { messages.push(data); wake(); };
    const next = async () => {
      if (messages.length === 0) await new Promise<void>((resolve) => { wake = resolve; });
      return messages.shift()!;
    };
    for (const listener of listeners) {
      listener({
        source: parentWindow, origin: 'https://host.example', ports: [channel.port2],
        data: { type: 'rhwp-connect', version: 1, sessionId: 's', capabilities: ['transferable-array-buffer', ...client] },
      });
    }
    const connected = await next();
    channel.port1.postMessage({ type: 'rhwp-request', version: 1, sessionId: 's', id: 1, method: 'agentTools.list' });
    return { capabilities: connected.capabilities as string[], response: await next() };
  };
  const agentTools = { list: async () => [], call: async () => null };

  const ready = await connect({ agentTools }, ['agent-tools-v1']);
  assert.ok(ready.capabilities.includes('agent-tools-v1'));
  assert.deepEqual(ready.response.result, []);
  assert.equal((await connect({ agentTools }, [])).response.error.code, 'UNSUPPORTED_CAPABILITY');
  const without = await connect({}, ['agent-tools-v1']);
  assert.ok(!without.capabilities.includes('agent-tools-v1'), 'AI 없는 빌드');
  assert.equal(without.response.error.code, 'UNSUPPORTED_CAPABILITY');
});
