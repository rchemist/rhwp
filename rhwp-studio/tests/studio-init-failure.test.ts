import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  assertStudioInitialized,
  initializeWasmWithRetry,
  STUDIO_INIT_FAILED,
  StudioInitializationError,
} from '../src/core/studio-init.ts';
import { installEmbedRuntime } from '../src/embed/runtime.ts';
import type { EmbedRpcHandlers } from '../src/embed/rpc-router.ts';

test('wasm 초기화는 한 번 더 시도하고, 두 번 다 실패하면 두 원인을 던진다', async () => {
  let calls = 0;
  const warnings: string[] = [];
  await initializeWasmWithRetry(async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('Failed to fetch');
  }, (m) => warnings.push(m));
  assert.equal(calls, 2);
  assert.match(warnings[0], /TypeError: Failed to fetch/);

  calls = 0;
  await assert.rejects(
    initializeWasmWithRetry(async () => {
      calls += 1;
      throw new Error(`attempt ${calls}`);
    }, () => {}),
    /WASM Error: attempt 2 \(first attempt: Error: attempt 1\)/,
  );
  assert.equal(calls, 2);
});

test('초기화 실패 원인이 있으면 ready는 STUDIO_INIT_FAILED로 거절한다', () => {
  assert.doesNotThrow(() => assertStudioInitialized(null));
  assert.throws(
    () => assertStudioInitialized('WASM TypeError: Failed to fetch'),
    (error: unknown) => error instanceof StudioInitializationError
      && error.code === STUDIO_INIT_FAILED
      && error.message === 'Studio initialization failed: WASM TypeError: Failed to fetch',
  );
});

test('main.ts는 wasm 초기화를 재시도하고 ready에서 실패를 확인한다', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(main, /await initializeWasmWithRetry\(\(\) => wasm\.initialize\(\)\);/);
  assert.match(main, /async ready\(\) \{\s*await initPromise;\s*assertStudioInitialized\(rendererInitializationError\);/);
});

test('embed runtime은 초기화 실패를 코드와 원인으로 호스트에 돌려준다', async () => {
  let messageListener!: (event: MessageEvent) => void;
  const parentWindow = { postMessage() {} };
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) { messageListener = listener; },
    removeEventListener() {},
  };
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {
      ready: async () => { assertStudioInitialized('WASM Error: boom'); return true; },
    } as unknown as EmbedRpcHandlers,
  });
  const channel = new MessageChannel();
  const response = new Promise<{ error?: { code: string; message: string } }>((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      if (data.type === 'rhwp-connected') {
        channel.port1.postMessage({ type: 'rhwp-request', version: 1, sessionId: 's', id: 1, method: 'ready', params: {} });
      } else resolve(data);
    };
  });
  channel.port1.start();
  messageListener({
    data: { type: 'rhwp-connect', version: 1, sessionId: 's', capabilities: ['transferable-array-buffer'] },
    source: parentWindow,
    origin: 'https://host.example',
    ports: [channel.port2],
  } as unknown as MessageEvent);
  try {
    assert.deepEqual((await response).error, {
      code: STUDIO_INIT_FAILED,
      message: 'Studio initialization failed: WASM Error: boom',
    });
  } finally {
    cleanup();
    channel.port1.close();
  }
});
