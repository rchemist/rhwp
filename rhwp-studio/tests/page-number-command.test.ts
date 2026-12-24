import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

// 쪽 번호 단추는 본문에서도 반응해야 한다. 서식 명령 뒤에는 캐럿의 화면 좌표를 다시 계산해야 한다.

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

async function withModules(run: (load: (path: string) => Promise<any>) => Promise<void>): Promise<void> {
  const server = await createServer({
    root: rootDir, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false },
  });
  try { await run((path) => server.ssrLoadModule(path)); }
  finally { await server.close(); }
}

test('쪽 번호 명령은 본문에서 창을 열고 머리말에서는 커서 자리에 넣는다', () => withModules(async (load) => {
  const { pageCommands } = await load('/src/command/commands/page.ts');
  const { PageNumberDialog } = await load('/src/ui/page-number-dialog.ts');
  const command = pageCommands.find((entry: { id: string }) => entry.id === 'page:page-number');

  const run = (inHeader: boolean) => {
    const calls: unknown[] = [];
    PageNumberDialog.prototype.show = function show(this: { sectionIndex: number }) {
      calls.push(['dialog', this.sectionIndex]);
    };
    const cursor = {
      isInHeaderFooter: () => inHeader, headerFooterMode: 'header',
      hfSectionIdx: 2, hfApplyTo: 0, hfPreviewPage: 0, hfParaIdx: 0, hfCharOffset: 3,
    };
    command.execute({
      getInputHandler: () => ({ cursor, getPosition: () => ({ sectionIndex: 1 }) }),
      wasm: {
        getPageNumberPosition: () => ({ exists: false }),
        insertFieldInHf: (...args: unknown[]) => { calls.push(['field', ...args]); return { ok: false }; },
      },
      eventBus: {},
    });
    return calls;
  };

  assert.deepEqual(run(false), [['dialog', 1]]);
  assert.deepEqual(run(true), [['field', 2, true, 0, 0, 3, 1]]);
}));

test('쪽 번호 창은 문서의 번호 모양을 지키고, 없는 것을 없애면 아무것도 바꾸지 않는다', () => withModules(async (load) => {
  const { PageNumberDialog } = await load('/src/ui/page-number-dialog.ts');
  const confirm = (current: object, position: string, checked: boolean) => {
    const calls: unknown[] = [];
    const dialog = new PageNumberDialog({
      getPageNumberPosition: () => current,
      setPageNumberPosition: (...args: unknown[]) => calls.push(args),
    }, { emit() {} }, 0);
    dialog.positionSelect = { value: position };
    dialog.dashInput = { checked };
    assert.equal(dialog.onConfirm(), true);
    return calls;
  };
  assert.deepEqual(confirm({ exists: false }, '5', false), [[0, 5, 0, false]]);
  assert.deepEqual(confirm({ exists: true, position: 2, format: 3, dash: true }, '6', true), [[0, 6, 3, true]]);
  assert.deepEqual(confirm({ exists: true, position: 2, format: 0, dash: false }, '0', false), [[0, 0, 0, false]]);
  assert.deepEqual(confirm({ exists: false }, '0', false), []);
}));

test('글자·문단 서식 뒤에는 선택을 두고 캐럿 좌표만 다시 계산한다', () => withModules(async (load) => {
  const { InputHandler } = await load('/src/engine/input-handler.ts');
  const run = (type: string) => {
    const calls: string[] = [];
    const ih = Object.create(InputHandler.prototype);
    Object.assign(ih, {
      cursor: {
        getPosition: () => ({}), getRect: () => null,
        moveTo: () => calls.push('moveTo'), resetPreferredX() {}, updateRect: () => calls.push('updateRect'),
      },
      history: { execute: () => ({}), consumeLastExecutionEffects: () => [] },
      caretLayoutReveal: { requestFor() {} },
      withCommandErrorBoundary: (_type: string, action: () => void) => action(),
      isOperationAllowedInEditMode: () => true,
      prepareTextMutationBeforeCursor: () => false,
      refreshAfterOperation: () => calls.push('refresh'),
    });
    ih.executeOperation({ kind: 'command', command: { type } });
    return calls;
  };
  assert.deepEqual(run('applyParaFormat'), ['updateRect', 'refresh']);
  assert.deepEqual(run('applyCharFormat'), ['updateRect', 'refresh']);
  assert.deepEqual(run('splitParagraph'), ['moveTo', 'refresh']);
}));
