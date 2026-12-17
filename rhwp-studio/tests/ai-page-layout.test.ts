// check_page_layout: 합성 HWPX 문서(실제 WASM 엔진이 조판한 값)로 쪽마다 결함을 정확히 알리고, 깨끗한 쪽은 비운다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { findPageLayoutProblems, type PageLayoutReader } from '../src/ai/tools/page-layout.ts';
import { openBlankDocument, wasmAvailable } from './support/ai-wasm-doc.ts';

const skip = !wasmAvailable && 'pkg/ WASM 빌드가 없습니다';
const packageDir = new URL('../../pkg/', import.meta.url);

/** 빈 문서에 문단을 `count`개 채우고(맨 앞 제외 `F1;`…) HWPX 로 저장했다 다시 연다. */
async function composed(build: (doc: any) => void): Promise<PageLayoutReader> {
  const { doc } = await openBlankDocument();
  build(doc);
  const { default: init, HwpDocument } = await import(new URL('rhwp.js', packageDir).href);
  await init({ module_or_path: readFileSync(new URL('rhwp_bg.wasm', packageDir)) });
  return new HwpDocument(doc.exportHwpx()) as PageLayoutReader;
}

function fill(doc: any, count: number): void {
  doc.insertText(0, 0, 0, '첫 문단');
  for (let index = 1; index < count; index += 1) {
    const length = doc.getParagraphLength(0, index - 1) as number;
    doc.splitParagraph(0, index - 1, length);
    doc.insertText(0, index, 0, `문단 ${index}`);
  }
}

/** 마지막 문단 뒤에 `rowPx` 높이의 한 칸 표를 둔다. */
function addTable(doc: any, rowPx: number): void {
  const last = (doc.getParagraphCount(0) as number) - 1;
  const length = doc.getParagraphLength(0, last) as number;
  doc.createTable(0, last, length, 1, 1);
  doc.setCellProperties(0, last + 1, 0, 0, JSON.stringify({ height: rowPx * 75 }));
}

const kinds = (findings: { kind: string; page: number }[]) => findings.map((f) => `${f.page}:${f.kind}`);

test('check_page_layout', { skip }, async (t) => {
  await t.test('깨끗한 문서는 비어 있다', async () => {
    const doc = await composed((d) => fill(d, 12));
    assert.deepEqual(findPageLayoutProblems(doc), []);
  });

  await t.test('표 행이 본문 아래를 넘으면 그 쪽의 past-bottom 하나만 알린다', async () => {
    const doc = await composed((d) => { fill(d, 3); addTable(d, 1200); });
    const found = findPageLayoutProblems(doc);
    assert.deepEqual(kinds(found), ['1:past-bottom']);
    assert.ok(found[0].top >= 150 && found[0].top < 300 && found[0].bottom === found[0].pageHeight, JSON.stringify(found[0]));
  });

  await t.test('표가 다음 쪽으로 밀려 아래가 크게 비면 blank-bottom 이고, 마지막 쪽은 알리지 않는다', async () => {
    const doc = await composed((d) => { fill(d, 22); addTable(d, 600); });
    const found = findPageLayoutProblems(doc);
    assert.deepEqual(kinds(found), ['1:blank-bottom']);
    assert.match(found[0].message, /bottom \d+% of the page body is blank/);
  });

  await t.test('쪽 나눔 앞으로 일부러 만든 빈 아래는 알리지 않는다', async () => {
    const doc = await composed((d) => { fill(d, 3); d.applyParaFormat(0, 2, '{"pageBreakBefore":true}'); });
    assert.equal(JSON.parse(doc.getDocumentInfo()).pageCount, 2);
    assert.deepEqual(findPageLayoutProblems(doc), []);
  });
});

// 엔진은 칸 안 글이 늘면 행을 키우므로 편집 API 로는 잘린 칸을 만들 수 없다 — 배치 값 모양으로 본다.
function fake(pages: { runs: unknown[]; controls: unknown[] }[], extra: Partial<PageLayoutReader> = {}): PageLayoutReader {
  return {
    getDocumentInfo: () => JSON.stringify({ pageCount: pages.length }),
    getPageInfo: () => JSON.stringify({ height: 1000, sectionIndex: 0, marginHeader: 50, marginTop: 50, marginBottom: 50, marginFooter: 50 }),
    getPageTextLayout: (i) => JSON.stringify({ runs: pages[i].runs }),
    getPageControlLayout: (i) => JSON.stringify({ controls: pages[i].controls }),
    ...extra,
  };
}
const line = (y: number, text = '줄') => ({ text, x: 100, y, w: 50, h: 20, secIdx: 0, paraIdx: 1 });
const table = (y: number, h: number) => ({ type: 'table', x: 100, y, w: 300, h, secIdx: 0, paraIdx: 4, controlIdx: 0 });
const cellRun = (y: number, w: number, text = '칸 글') => ({
  text, x: 110, y, w, h: 20, secIdx: 0, parentParaIdx: 4, cellPath: [{ controlIndex: 0, cellIndex: 0 }],
});

test('check_page_layout: 배치 값 모양별', async (t) => {
  await t.test('표 바깥으로 나간 칸 글만 cell-clip 이다', () => {
    const clipped = fake([{ runs: [line(100), cellRun(210, 400, '넘치는 긴 글')], controls: [table(200, 60)] }]);
    const found = findPageLayoutProblems(clipped);
    assert.deepEqual(kinds(found), ['1:cell-clip']);
    assert.match(found[0].message, /넘치는 긴 글/);
    const fits = fake([{ runs: [line(100), cellRun(210, 100), cellRun(230, 100)], controls: [table(200, 60)] }]);
    assert.deepEqual(findPageLayoutProblems(fits), []);
    // 글자 끝 위치가 칸 밖이면 상자 폭이 칸에 맞춰져 있어도 잘린 것이다.
    const reach = fake([{ runs: [line(100), { ...cellRun(210, 100), charX: [0, 150, 500] }], controls: [table(200, 60)] }]);
    assert.deepEqual(kinds(findPageLayoutProblems(reach)), ['1:cell-clip']);
  });

  await t.test('글상자·머리말 표·글 뒤 개체는 본문 아래를 넘어도 알리지 않는다', () => {
    const outside = [
      { type: 'shape', x: 100, y: 940, w: 200, h: 40 },
      { ...table(960, 30), headerFooter: { kind: 'footer' } },
      { type: 'image', x: 0, y: 0, w: 800, h: 1000, wrap: 'behindText' },
    ];
    const doc = fake([{ runs: [...[100, 200, 300, 400, 500, 600, 700, 800].map((y) => line(y)), line(940, '상자 안 글')], controls: outside }]);
    assert.deepEqual(findPageLayoutProblems(doc), []);
    // 본문 글줄이 아래 여백으로 내려가면 알린다.
    const past = fake([{ runs: [...[100, 200, 300, 400, 500, 600, 700, 800].map((y) => line(y)), line(935)], controls: [] }]);
    assert.deepEqual(kinds(findPageLayoutProblems(past)), ['1:past-bottom']);
  });

  await t.test('본문 가운데 큰 빈 띠는 blank-gap, 빈 줄은 글로 세지 않는다', () => {
    const gap = fake([{ runs: [line(100), line(600)], controls: [] }]);
    assert.deepEqual(kinds(findPageLayoutProblems(gap)), ['1:blank-gap']);
    const empties = fake([{ runs: [line(100), line(300, ''), line(500, '  '), line(600)], controls: [] }]);
    assert.deepEqual(kinds(findPageLayoutProblems(empties)), ['1:blank-gap']);
    const dense = fake([{ runs: [100, 200, 300, 400, 500, 600, 700, 800].map((y) => line(y)), controls: [] }]);
    assert.deepEqual(findPageLayoutProblems(dense), []);
  });

  await t.test('구역이 바뀌거나 쪽 나눔 앞이면 빈 아래를 알리지 않고, 그 밖에는 알린다', () => {
    const short = { runs: [line(100)], controls: [] };
    const next = { runs: [line(100)], controls: [] };
    assert.deepEqual(kinds(findPageLayoutProblems(fake([short, next]))), ['1:blank-bottom']);
    const sections = fake([short, next], {
      getPageInfo: (i) => JSON.stringify({ height: 1000, sectionIndex: i, marginHeader: 50, marginTop: 50, marginBottom: 50, marginFooter: 50 }),
    });
    assert.deepEqual(findPageLayoutProblems(sections), []);
    const broken = fake([short, next], { getParaPropertiesAt: () => JSON.stringify({ pageBreakBefore: true }) });
    assert.deepEqual(findPageLayoutProblems(broken), []);
  });

  await t.test('쪽 정보나 컨트롤 배치 질의가 없으면 빈 결과', () => {
    const doc = fake([{ runs: [line(100)], controls: [] }]);
    assert.deepEqual(findPageLayoutProblems({ ...doc, getPageInfo: undefined }), []);
  });
});
