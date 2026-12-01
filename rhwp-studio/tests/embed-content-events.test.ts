import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  CONTENT_CHANGE_DEBOUNCE_MS,
  subscribeContentChangeEvents,
  type RhwpContentChangedEventV1,
} from '../src/embed/content-events.ts';

/** eventBus.on 만 흉내 내는 버스 — 테스트에서 emit 하려면 핸들러를 기억한다. */
function fakeBus() {
  const handlers = new Map<string, Array<(payload: unknown) => void>>();
  const offs: Array<() => void> = [];
  return {
    on(event: string, handler: (payload: unknown) => void) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      const off = () => {
        const current = handlers.get(event) ?? [];
        const i = current.indexOf(handler);
        if (i !== -1) current.splice(i, 1);
        offs.push(off);
      };
      return off;
    },
    emit(event: string, payload?: unknown) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler(payload);
    },
    count(event: string): number {
      return (handlers.get(event) ?? []).length;
    },
    offs,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Snapshot = { documentEpoch: number; changeSeq: number; dirty: boolean };

function harness(snapshotFn?: () => Snapshot, debounceMs = 20) {
  const bus = fakeBus();
  const events: RhwpContentChangedEventV1[] = [];
  let snapshotCallCount = 0;
  const snapshot = (): Snapshot => {
    snapshotCallCount += 1;
    return snapshotFn ? snapshotFn() : { documentEpoch: 3, changeSeq: 1, dirty: true };
  };
  const off = subscribeContentChangeEvents(bus, { snapshot }, (event) => events.push(event), debounceMs);
  return { bus, events, off, calls: () => snapshotCallCount };
}

test('사람 편집은 250ms 안에 dirty 이벤트로 온다(스로틀 디바운스)', async () => {
  const { bus, events, off, calls } = harness();
  // 타이핑 세 번 — 창 안에 몬 변경은 하나로 합쳐진다.
  bus.emit('document-mutated', 'input-handler-edit');
  bus.emit('document-mutated', 'input-handler-edit');
  bus.emit('document-mutated', 'input-handler-cell-overflow');
  assert.equal(events.length, 0); // 즉시 오지 않는다
  await sleep(40);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    schemaVersion: 1, reason: 'user-edit', documentEpoch: 3, changeSeq: 1, dirty: true,
  });
  assert.ok(calls() >= 1); // 발화 시점에 스냅숏을 새로 읽는다
  off();
});

test('에이전트 편집은 agent-edit 사유로 온다', async () => {
  const { bus, events, off } = harness(() => ({ documentEpoch: 2, changeSeq: 5, dirty: true }));
  bus.emit('document-mutated', 'document-agent');
  await sleep(40);
  assert.deepEqual(events[0], {
    schemaVersion: 1, reason: 'agent-edit', documentEpoch: 2, changeSeq: 5, dirty: true,
  });
  off();
});

test('호스트 저장 통지는 host-save·dirty:false 로, 문서 로드는 document-load로 온다', async () => {
  const saved = harness(() => ({ documentEpoch: 3, changeSeq: 7, dirty: false }));
  saved.bus.emit('document-mutated', 'input-handler-edit'); // 먼저 더러워졌다가
  saved.bus.emit('document-dirty-changed', { dirty: false, reason: 'host-save' });
  await sleep(40);
  assert.equal(saved.events.length, 1);
  assert.deepEqual(saved.events[0], {
    schemaVersion: 1, reason: 'host-save', documentEpoch: 3, changeSeq: 7, dirty: false,
  });
  saved.off();

  const loaded = harness(() => ({ documentEpoch: 4, changeSeq: 0, dirty: false }));
  loaded.bus.emit('document-dirty-changed', { dirty: false, reason: 'document-initialized' });
  await sleep(40);
  assert.deepEqual(loaded.events[0], {
    schemaVersion: 1, reason: 'document-load', documentEpoch: 4, changeSeq: 0, dirty: false,
  });
  loaded.off();
});

test('되돌리기·다시 실행(document-mutated)과 대화상자 적용(document-changed)도 온다', async () => {
  const { bus, events, off } = harness();
  bus.emit('document-mutated', 'document-agent'); // undo/redo 포함 — afterEdit 경로
  bus.emit('document-changed'); // 대화상자 적용은 reason 없이도 온다
  await sleep(40);
  // 창 안의 마지막 사유 하나로 합쳐진다
  assert.equal(events.length, 1);
  assert.equal(events[0].reason, 'user-edit');
  off();
});

test('이어진 타이핑은 첫 변경 뒤 250ms 안에 계속 알린다(묻히지 않는다)', async () => {
  const { bus, events, off } = harness(undefined, 30);
  bus.emit('document-mutated', 'input-handler-edit');
  await sleep(15);
  bus.emit('document-mutated', 'input-handler-edit'); // 창 안 재입력 — 타이머 리셋되지 않는다
  await sleep(25); // 첫 emit +40ms 지점
  assert.equal(events.length, 1, '첫 변경 뒤 debounce 안에 한 번은 와야 한다');
  bus.emit('document-mutated', 'input-handler-edit'); // 다음 창 시작
  await sleep(40);
  assert.equal(events.length, 2);
  off();
});

test('구독 해제는 대기 중인 발화를 취소하고 세 구독을 모두 떼는지 소스로 확인한다', async () => {
  const { bus, events, off } = harness();
  bus.emit('document-mutated', 'input-handler-edit');
  off();
  await sleep(40);
  assert.equal(events.length, 0);
  assert.equal(bus.count('document-mutated'), 0);
  assert.equal(bus.count('document-changed'), 0);
  assert.equal(bus.count('document-dirty-changed'), 0);

  const source = readFileSync(new URL('../src/embed/content-events.ts', import.meta.url), 'utf8');
  assert.match(source, /CONTENT_CHANGE_DEBOUNCE_MS = 250/);
});

test('디바운스 기본값은 250ms로 export된 상수와 같다', () => {
  assert.equal(CONTENT_CHANGE_DEBOUNCE_MS, 250);
});
