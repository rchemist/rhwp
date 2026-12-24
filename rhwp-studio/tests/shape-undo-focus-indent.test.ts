import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { indentStep, outlineStyleLevel } from '../src/engine/indent-step.ts';

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

async function withModules(run: (load: (path: string) => Promise<any>) => Promise<void>): Promise<void> {
  const server = await createServer({
    root: rootDir, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false },
  });
  try { await run((path) => server.ssrLoadModule(path)); }
  finally { await server.close(); }
}

test('도형은 되돌리기 기록을 거쳐 넣고, 넣지 못하면 선택하지 않는다', () => withModules(async (load) => {
  const { InputHandler } = await load('/src/engine/input-handler.ts');
  const insert = (ok: boolean) => {
    const calls: unknown[] = [];
    const ih = Object.create(InputHandler.prototype);
    Object.assign(ih, {
      cursor: {
        getPosition: () => ({ sectionIndex: 1, paragraphIndex: 2, charOffset: 3 }),
        enterPictureObjectSelectionDirect: (...args: unknown[]) => calls.push(['select', ...args]),
      },
      caret: { hide() {} }, selectionRenderer: { clear() {} }, renderPictureObjectSelection() {},
      eventBus: { emit() {} },
      executeOperation: (desc: any) => {
        const after = desc.operation({ createShapeControl: () => ({ ok, paraIdx: 4, controlIdx: 5 }) });
        calls.push([desc.kind, desc.operationType, after?.charOffset ?? null]);
      },
    });
    ih.insertShapeControl({ sectionIdx: 1 }, 'shape');
    return calls;
  };
  assert.deepEqual(insert(true), [['snapshot', 'insertShape', 3], ['select', 1, 4, 5, 'shape']]);
  assert.deepEqual(insert(false), [['snapshot', 'insertShape', null]]);
}));

test('문단 번호는 글머리표를 번호로 바꾸고, 번호는 해제한다', () => withModules(async (load) => {
  const { InputHandler } = await load('/src/engine/input-handler.ts');
  const toggle = (headType: string) => {
    let applied: any;
    const ih = Object.create(InputHandler.prototype);
    Object.assign(ih, {
      getParaProperties: () => ({ headType }), wasm: { ensureDefaultNumbering: () => 7 },
      applyParaFormat: (props: unknown) => { applied = props; }, focusTextarea() {},
    });
    ih.toggleNumbering();
    return applied.headType;
  };
  assert.deepEqual(['None', 'Bullet', 'Number', 'Outline'].map(toggle), ['Number', 'Number', 'None', 'None']);
}));

test('들여쓰기는 번호 수준이나 왼쪽 여백을 한 단계 옮기고 끝에서는 멈춘다', () => {
  assert.deepEqual(indentStep({ headType: 'Number', paraLevel: 1 }, 1), { paraLevel: 2 });
  assert.deepEqual(indentStep({ headType: 'Number', paraLevel: 1 }, -1), { paraLevel: 0 });
  assert.equal(indentStep({ headType: 'Number', paraLevel: 0 }, -1), null);
  assert.equal(indentStep({ headType: 'Outline', paraLevel: 6 }, 1), null);
  assert.deepEqual(indentStep({ headType: 'None', marginLeftPx: 0 }, 1), { marginLeft: 2000 });
  assert.deepEqual(indentStep({ headType: 'Bullet', marginLeftPx: 20 }, -1), { marginLeft: 1000 });
  assert.deepEqual(indentStep({ marginLeftPx: 4 }, -1), { marginLeft: 0 });
  assert.equal(indentStep({ marginLeftPx: 0 }, -1), null);
  assert.deepEqual(['개요 1', '개요7', '개요 8', '바탕글'].map(outlineStyleLevel), [1, 7, null, null]);
});

test('여러 문단을 들여쓰면 문단마다 제 수준에서 옮기고 개요는 아래 수준 스타일이 된다', () => withModules(async (load) => {
  const { InputHandler } = await load('/src/engine/input-handler.ts');
  const run = (styles: string[]) => {
    const calls: unknown[] = [];
    const wasm = {
      getStyleList: () => [1, 2, 3].map(level => ({ id: 10 + level, name: `개요 ${level}` })),
      getStyleAt: (_sec: number, para: number) => ({ name: styles[para] }),
      getParaPropertiesAt: (_sec: number, para: number) => ({ headType: 'Number', paraLevel: para, paraShapeId: para }),
      applyParaFormat: (_sec: number, para: number, json: string) => calls.push([para, JSON.parse(json)]),
      applyStyle: (_sec: number, para: number, id: number) => calls.push([para, id]),
      runInBatch: (fn: () => void) => fn(),
    };
    const ih = Object.create(InputHandler.prototype);
    Object.assign(ih, {
      wasm, cursor: { getPosition: () => ({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 }) },
      getParaFormatTargetsAtCursor: () => styles.map((_, para) => ({ kind: 'body', sec: 0, para })),
      executeOperation: (desc: any) => { calls.push(desc.kind); (desc.command?.execute.bind(desc.command) ?? desc.operation)(wasm); },
    });
    ih.changeIndent(1);
    return calls;
  };
  assert.deepEqual(run(['바탕글', '바탕글']), ['command', [0, { paraLevel: 1 }], [1, { paraLevel: 2 }]]);
  assert.deepEqual(run(['개요 1', '개요 2', '바탕글']), ['snapshot', [0, 12], [1, 13], [2, { paraLevel: 3 }]]);
}));
