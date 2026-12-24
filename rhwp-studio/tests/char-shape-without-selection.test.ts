import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

// 글자 모양 창은 텍스트 선택이 없어도 열려야 한다. 창의 값은 선택 범위, 셀 블록, 다음 입력 글자
// 중 지금 상태에 맞는 대상으로 간다.

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));

test('글자 모양 창은 캐럿과 셀 블록에서도 열리고 알맞은 대상에 적용한다', async () => {
  const server = await createServer({
    root: rootDir, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, ws: false },
  });
  try {
    const { formatCommands } = await server.ssrLoadModule('/src/command/commands/format.ts');
    const { CharShapeDialog } = await server.ssrLoadModule('/src/ui/char-shape-dialog.ts');
    const { InputHandler } = await server.ssrLoadModule('/src/engine/input-handler.ts');
    const command = formatCommands.find((entry: { id: string }) => entry.id === 'format:char-shape');

    let opened = 0;
    CharShapeDialog.prototype.show = function show(this: { onApply(mods: object): void }) {
      opened++;
      this.onApply({ fontName: '돋움' });
    };

    const at = (charOffset: number) => ({ sectionIndex: 0, paragraphIndex: 0, charOffset });
    const run = (state: {
      range?: [number, number]; cellBlock?: boolean; footnote?: boolean; header?: boolean; headerRange?: boolean;
    }) => {
      opened = 0;
      const calls: unknown[] = [];
      const ih = Object.create(InputHandler.prototype);
      ih.cursor = {
        getSelectionOrdered: () => state.range ? { start: at(state.range[0]), end: at(state.range[1]) } : null,
        isInCellSelectionMode: () => state.cellBlock === true,
        isInHeaderFooter: () => state.header === true,
        isInFootnote: () => state.footnote === true,
      };
      ih.getCharProperties = () => ({});
      ih.getNonEmptyHeaderFooterSelection = () => state.headerRange ? {} : null;
      ih.applyCharPropsToRange = (start: { charOffset: number }, end: { charOffset: number }, mods: object) =>
        calls.push(['range', start.charOffset, end.charOffset, mods]);
      ih.applyCharFormat = (mods: object) => calls.push(['cursor', mods]);
      command.execute({ getInputHandler: () => ih, wasm: { findOrCreateFontId: () => 7 }, eventBus: {} });
      return { opened, calls };
    };

    const cursor = { opened: 1, calls: [['cursor', { fontId: 7 }]] };
    assert.deepEqual(run({}), cursor, '캐럿');
    assert.deepEqual(run({ range: [2, 2] }), cursor, '빈 선택');
    assert.deepEqual(run({ cellBlock: true }), cursor, '셀 블록');
    assert.deepEqual(run({ range: [1, 4] }), { opened: 1, calls: [['range', 1, 4, { fontId: 7 }]] }, '글자 선택');
    assert.deepEqual(run({ header: true, headerRange: true }), cursor, '머리말 글자 선택');
    // 적용할 수 없는 자리에서는 값을 버리는 창을 띄우지 않는다.
    assert.deepEqual(run({ header: true }), { opened: 0, calls: [] }, '머리말 캐럿');
    assert.deepEqual(run({ footnote: true }), { opened: 0, calls: [] }, '각주');
  } finally {
    await server.close();
  }
});
