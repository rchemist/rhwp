import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  HOST_SHORTCUT_COMMAND_IDS,
  createHostShortcutRouter,
  normalizeHostShortcutIds,
  resolveHostShortcutId,
  type HostShortcutKeyEventLike,
} from '../src/embed/host-shortcuts.ts';
import { installEmbedRuntime } from '../src/embed/runtime.ts';
import type { EmbedRpcHandlers } from '../src/embed/rpc-router.ts';

function key(overrides: Partial<HostShortcutKeyEventLike> = {}): HostShortcutKeyEventLike & {
  prevented: boolean;
  stopped: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
} {
  return {
    key: 's',
    code: 'KeyS',
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true; },
    stopImmediatePropagation() { this.stopped = true; },
    ...overrides,
  };
}

test('호스트 단축키 allowlist는 파일 수명주기 아이디와 호스트 전용 file:close다', () => {
  assert.deepEqual([...HOST_SHORTCUT_COMMAND_IDS], [
    'file:save',
    'file:save-as',
    'file:open',
    'file:print',
    'file:new-doc',
    'file:close',
  ]);
});

test('normalizeHostShortcutIds는 allowlist 밖·중복·잡값을 버린다', () => {
  assert.deepEqual(
    normalizeHostShortcutIds(['file:save', 'file:save', 'file:close', 'view:zoom-100', 7, null, '']),
    ['file:save', 'file:close'],
  );
  assert.deepEqual(normalizeHostShortcutIds(undefined), []);
  assert.deepEqual(normalizeHostShortcutIds('file:save'), []);
  assert.deepEqual(normalizeHostShortcutIds(['x'.repeat(129)]), []);
});

test('resolveHostShortcutId는 studio 단축키 맵과 같은 조합을 안다(IME·code 폴백 포함)', () => {
  const claimed = new Set([
    'file:save', 'file:save-as', 'file:open', 'file:print', 'file:new-doc', 'file:close',
  ]);
  // 저장: Ctrl+S / Cmd+S / 한글 ㄴ / IME Process + code
  assert.equal(resolveHostShortcutId(key(), claimed), 'file:save');
  assert.equal(resolveHostShortcutId(key({ metaKey: true, ctrlKey: false }), claimed), 'file:save');
  assert.equal(resolveHostShortcutId(key({ key: 'ㄴ', code: '' }), claimed), 'file:save');
  assert.equal(resolveHostShortcutId(key({ key: 'Process' }), claimed), 'file:save');
  // 다른 이름으로 저장: Shift 포함 — 한글은 ㅆ 로 온다
  assert.equal(resolveHostShortcutId(key({ shiftKey: true }), claimed), 'file:save-as');
  assert.equal(resolveHostShortcutId(key({ shiftKey: true, key: 'ㅆ', code: '' }), claimed), 'file:save-as');
  assert.equal(resolveHostShortcutId(key({ shiftKey: true, key: 'ㄴ', code: '' }), claimed), 'file:save-as');
  // 열기 / 인쇄(무Shift) / 새 문서(Alt+N) / 닫기
  assert.equal(resolveHostShortcutId(key({ key: 'o', code: 'KeyO' }), claimed), 'file:open');
  assert.equal(resolveHostShortcutId(key({ key: 'ㅐ', code: '' }), claimed), 'file:open');
  assert.equal(resolveHostShortcutId(key({ key: 'p', code: 'KeyP' }), claimed), 'file:print');
  assert.equal(resolveHostShortcutId(key({ key: 'ㅔ', code: '' }), claimed), 'file:print');
  assert.equal(
    resolveHostShortcutId(key({ key: 'n', code: 'KeyN', ctrlKey: false, altKey: true }), claimed),
    'file:new-doc',
  );
  assert.equal(
    resolveHostShortcutId(key({ key: 'ㅜ', code: '', ctrlKey: false, altKey: true }), claimed),
    'file:new-doc',
  );
  assert.equal(resolveHostShortcutId(key({ key: 'w', code: 'KeyW' }), claimed), 'file:close');
  assert.equal(resolveHostShortcutId(key({ key: 'ㅈ', code: '' }), claimed), 'file:close');

  // 선언에 없는 아이디·어긋난 조합은 null
  const onlySave = new Set(['file:save']);
  assert.equal(resolveHostShortcutId(key({ key: 'w', code: 'KeyW' }), onlySave), null);
  assert.equal(resolveHostShortcutId(key({ altKey: true }), claimed), null); // Ctrl+Alt+S
  assert.equal(resolveHostShortcutId(key({ key: 'p', shiftKey: true, code: 'KeyP' }), claimed), null); // Ctrl+Shift+P
  assert.equal(
    resolveHostShortcutId(key({ key: 'n', ctrlKey: true, shiftKey: true, code: 'KeyN' }), claimed),
    null,
  );
  assert.equal(
    resolveHostShortcutId(key({ key: 's', ctrlKey: false, metaKey: false }), claimed),
    null,
  );
  assert.equal(
    resolveHostShortcutId(key({ key: 'n', code: 'KeyN', ctrlKey: false, metaKey: false, altKey: true, shiftKey: true }), claimed),
    null,
  );
});

test('라우터는 선언된 단축키를 가로채 호스트에게 보내고, 아니면 놓아둔다', () => {
  const router = createHostShortcutRouter();
  const posted: string[] = [];
  router.configure(['file:save', 'file:close'], (id) => posted.push(id));

  const intercepted = key();
  assert.equal(router.handleCaptureKeydown(intercepted), true);
  assert.equal(intercepted.prevented, true);
  assert.equal(intercepted.stopped, true);
  assert.deepEqual(posted, ['file:save']);

  // 미선언 키는 false — 기존 isEmbedSwallowedFileShortcut 경로가 처리한다
  assert.equal(router.handleCaptureKeydown(key({ key: 'p', code: 'KeyP' })), false);
  // 정규화에서 버려진 선언만으로는 아무것도 가로채지 않는다
  router.configure(['view:zoom-in'], () => {});
  assert.equal(router.claimed.size, 0);
  assert.equal(router.handleCaptureKeydown(key()), false);
  // reset은 선언과 발신을 모두 떼고, 재설정하면 다시 산다
  router.configure(['file:save'], (id) => posted.push(id));
  router.reset();
  assert.equal(router.claimed.size, 0);
  assert.equal(router.handleCaptureKeydown(key()), false);
  router.configure(['file:save'], (id) => posted.push(id));
  assert.equal(router.handleCaptureKeydown(key()), true);
  assert.deepEqual(posted, ['file:save', 'file:save']);
});

test('main.ts embed capture 핸들러는 라우터를 먼저 본다', () => {
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  assert.match(source, /createHostShortcutRouter\(\)/);
  assert.match(
    source,
    /addEventListener\('keydown', \(e\) => \{\s*if \(router\.handleCaptureKeydown\(e\)\) return;\s*if \(isEmbedSwallowedFileShortcut\(e\)\) e\.preventDefault\(\);\s*\}, true\)/,
  );
});

test('embed runtime은 hostShortcuts 선언을 정규화해 묶고 hostShortcut 이벤트를 보낸다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const router = createHostShortcutRouter();
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
    hostShortcutRouter: router,
  });
  const channel = new MessageChannel();
  const hostEvent = new Promise<Record<string, unknown>>((resolve) => {
    channel.port1.onmessage = ({ data }) => {
      if (data.type === 'rhwp-connected') {
        // SDK 호스트 쪽 키보드 경로에서 Ctrl+Shift+S 를 누른 상황을 재현한다.
        const event = {
          key: 's', code: 'KeyS', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true,
        } as KeyboardEvent;
        let prevented = false;
        event.preventDefault = () => { prevented = true; };
        event.stopImmediatePropagation = () => {};
        router.handleCaptureKeydown(event);
        assert.equal(prevented, true);
      }
      if (data.type === 'rhwp-event') resolve(data);
    };
    channel.port1.start();
  });

  try {
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'shortcut-envelope',
        // 중복·allowlist 밖 값은 정규화에서 버려진다.
        capabilities: ['transferable-array-buffer', 'host-shortcut-v1'],
        hostShortcuts: ['file:save-as', 'file:save-as', 'automation-v1'],
      },
      source: parentWindow,
      origin: 'https://host.example',
      ports: [channel.port2],
    } as unknown as MessageEvent);
    assert.deepEqual([...router.claimed], ['file:save-as']);
    assert.deepEqual(await hostEvent, {
      type: 'rhwp-event', version: 1, sessionId: 'shortcut-envelope',
      event: 'hostShortcut', payload: { schemaVersion: 1, commandId: 'file:save-as' },
    });
  } finally {
    cleanup();
    channel.port1.close();
  }
});

test('embed runtime은 host-shortcut capability 없는 연결에서 라우터를 묶지 않는다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const router = createHostShortcutRouter();
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
    hostShortcutRouter: router,
  });

  try {
    const channel = new MessageChannel();
    const connected = new Promise<void>((resolve) => {
      channel.port1.onmessage = ({ data }) => {
        if (data.type === 'rhwp-connected') resolve();
      };
      channel.port1.start();
    });
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'no-shortcut-cap',
        // hostShortcuts 를 실어 보내도 capability 가 없으면 무시한다
        capabilities: ['transferable-array-buffer'],
        hostShortcuts: ['file:save'],
      },
      source: parentWindow,
      origin: 'https://host.example',
      ports: [channel.port2],
    } as unknown as MessageEvent);
    await connected;
    assert.equal(router.claimed.size, 0);
    channel.port1.close();
  } finally {
    cleanup();
  }
});

test('embed runtime 정리는 호스트 단축키 라우터 선언을 함께 비운다', async () => {
  let messageListener: (event: MessageEvent) => void = () => {};
  const hostWindow = {
    addEventListener(_type: string, listener: (event: MessageEvent) => void) {
      messageListener = listener;
    },
    removeEventListener() {},
  };
  const parentWindow = { postMessage() {} };
  const router = createHostShortcutRouter();
  const cleanup = installEmbedRuntime({
    hostWindow: hostWindow as unknown as Window,
    parentWindow: parentWindow as unknown as Window,
    handlers: {} as EmbedRpcHandlers,
    hostShortcutRouter: router,
  });

  try {
    const channel = new MessageChannel();
    const connected = new Promise<void>((resolve) => {
      channel.port1.onmessage = ({ data }) => {
        if (data.type === 'rhwp-connected') resolve();
      };
      channel.port1.start();
    });
    messageListener({
      data: {
        type: 'rhwp-connect', version: 1, sessionId: 'cleanup-shortcut',
        capabilities: ['transferable-array-buffer', 'host-shortcut-v1'],
        hostShortcuts: ['file:save'],
      },
      source: parentWindow,
      origin: 'https://host.example',
      ports: [channel.port2],
    } as unknown as MessageEvent);
    await connected;
    assert.deepEqual([...router.claimed], ['file:save']);
    cleanup();
    assert.equal(router.claimed.size, 0);
    channel.port1.close();
  } finally {
    // cleanup 은 이미 불렀다
  }
});

test('hostShortcut 이벤트는 연결 port로 정해진 envelope로 온다', () => {
  // envelope 모양은 위 'hostShortcuts 선언을 정규화해 묶고' 테스트가 온전히 검증한다.
  // 이 자리는 이벤트 이름 계약 회귀 방지용 마커다.
  const source = readFileSync(new URL('../src/embed/runtime.ts', import.meta.url), 'utf8');
  assert.match(
    source,
    /event: 'hostShortcut',\s*payload: \{ schemaVersion: 1, commandId \},/,
  );
});
