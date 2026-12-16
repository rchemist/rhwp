// 대체 글꼴의 괄호·따옴표 잉크가 원본 글자 칸을 벗어나지 않는지 실제 Canvas 2D paint로 확인한다.
// 외부 웹글꼴을 끈 조건(데스크톱 번들)이라 `함초롬바탕`·`바탕` 등은 번들 대체 글꼴로 그려진다.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { runTest, loadApp } from './helpers.mjs';

const FONTS = ['함초롬바탕', '바탕', '휴먼명조', '한양신명조'];
const LINES = ['가(가)나〔나〕다', '가‘다’라“라”마'];
const PAIRED = new Set(['(', ')', '〔', '〕', '‘', '’', '“', '”']);

await runTest('대체 글꼴의 괄호·따옴표 잉크', async ({ page }) => {
  await loadApp(page, '?renderer=canvas2d');
  const cases = await page.evaluate(async ({ FONTS, LINES }) => {
    const wasm = window.__wasm;
    const { loadWebFonts } = await import('/src/core/font-loader.ts');
    const scale = 3;
    const cases = [];
    for (const font of FONTS) {
      for (const [line, shadowType] of LINES.flatMap(text => [[text, 0], [text, 1]])) {
        wasm.createNewDocument();
        const id = wasm.doc.findOrCreateFontId(font);
        wasm.doc.insertText(0, 0, 0, line);
        wasm.doc.applyCharFormat(0, 0, 0, [...line].length,
          JSON.stringify({ fontId: id, fontSize: 3200, shadowType }));
        await loadWebFonts([font], undefined, { disableExternalWebFonts: true });
        const canvas = document.createElement('canvas');
        const painted = [];
        const proto = CanvasRenderingContext2D.prototype;
        const fillText = proto.fillText;
        proto.fillText = function (text, x, y, ...rest) {
          if (this.canvas === canvas) {
            const m = this.getTransform();
            const k = this.measureText(text);
            const origin = m.a * x + m.e;
            painted.push({ text,
              left: (origin - k.actualBoundingBoxLeft * m.a) / scale,
              right: (origin + k.actualBoundingBoxRight * m.a) / scale,
              box: k.width, em: Number(/([\d.]+)px/.exec(this.font)[1]) });
          }
          return fillText.call(this, text, x, y, ...rest);
        };
        // 첫 paint로 CSS 글꼴을 요청하고, 공급이 끝난 뒤 다시 그린 결과를 잰다.
        wasm.doc.renderPageToCanvas(0, canvas, scale);
        await document.fonts.ready;
        painted.length = 0;
        wasm.doc.renderPageToCanvas(0, canvas, scale);
        proto.fillText = fillText;
        const cells = [...line].map((ch, i) => ({ ch,
          start: JSON.parse(wasm.doc.getCursorRect(0, 0, i)).x,
          end: JSON.parse(wasm.doc.getCursorRect(0, 0, i + 1)).x }));
        cases.push({ font, line, shadowType, cells, painted, png: canvas.toDataURL() });
      }
    }
    return cases;
  }, { FONTS, LINES });

  let substituted = 0;
  const failures = [];
  for (const [index, { font, line, shadowType, cells, painted, png }] of cases.entries()) {
    if (process.env.PNG_DIR) {
      writeFileSync(`${process.env.PNG_DIR}/paired-${index}.png`, Buffer.from(png.split(',')[1], 'base64'));
    }
    let at = 0;
    for (const { ch, start, end } of cells) {
      // 그림자 pass가 있으면 같은 글자가 두 번이다. 마지막(본문) pass를 잰다.
      const found = painted.findIndex((p, i) => i >= at && p.text === ch);
      assert.ok(found >= 0, `${font} ${line}: '${ch}' 미출력`);
      at = found + 1;
      if (!PAIRED.has(ch)) continue;
      const glyph = painted.findLast(p => p.text === ch);
      if (glyph.box > (end - start) * 1.1 + 0.25) substituted += 1;
      const inside = glyph.left >= start - 0.75 && glyph.right <= end + 0.75;
      const visible = glyph.right - glyph.left >= glyph.em * 0.09;
      if (!inside || !visible) {
        failures.push(`${font} 그림자${shadowType} '${ch}' 칸 [${start.toFixed(1)}, ${end.toFixed(1)}]`
          + ` 잉크 [${glyph.left.toFixed(1)}, ${glyph.right.toFixed(1)}]`);
      }
    }
  }
  console.log(`  전각 대체 상자 ${substituted}건, 위반 ${failures.length}건`);
  assert.ok(substituted > 0, '대체 글꼴 조건이 재현되지 않았습니다');
  assert.deepEqual(failures, []);
});
