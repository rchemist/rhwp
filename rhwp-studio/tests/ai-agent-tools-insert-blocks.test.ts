// 관계형: insert_blocks 가 실제 WASM 문서에 블록을 차례대로 넣고, 트랜잭션 한 번(undo 한 단계)으로
// 끝나는지 검증한다. 문서는 빈 새 문서(합성)만 쓴다. 실물 px 고정 검사가 아니다.
import test from 'node:test';
import assert from 'node:assert/strict';

import { executeReadTool } from '../src/ai/tools/read-tools.ts';
import { WriteRefused, prepareWrite } from '../src/ai/tools/write-tools.ts';
import { openBlankDocument, wasmAvailable } from './support/ai-wasm-doc.ts';

const call = (input: unknown) => ({ id: 't', name: 'insert_blocks', input });
const refused = (pattern: RegExp) => (error: unknown) => error instanceof WriteRefused && pattern.test(error.message);

const ALL_BLOCKS = [
  { type: 'heading', level: 1, text: '사업 개요' },
  { type: 'paragraph', text: '본문 문단이다.' },
  { type: 'bullets', items: ['첫째 항목', '둘째 항목'] },
  { type: 'numbered', items: ['하나', '둘'] },
  { type: 'table', rows: [['구분', '내용'], ['기간', '6개월']], header: true },
  { type: 'page_break' },
  { type: 'heading', level: 2, text: '추진 일정' },
];

test('insert_blocks', { skip: !wasmAvailable && 'pkg/ WASM 빌드가 없습니다' }, async (t) => {
  await t.test('모든 블록을 한 트랜잭션에 넣고 되돌리면 원래 문서다', async () => {
    const d = await openBlankDocument();
    const before = d.snapshot();
    const proposal = prepareWrite(d.host, call({ position: 'end', blocks: ALL_BLOCKS }));
    assert.deepEqual(d.snapshot(), before, '제안은 문서를 바꾸지 않는다');
    await proposal.apply();
    assert.equal(d.transactions(), 1);

    const rows = d.paragraphs();
    const pick = (text: string) => rows.find((row) => row.text === text)!;
    assert.equal(pick('사업 개요').style, '개요 1');
    assert.equal(pick('추진 일정').style, '개요 2');
    assert.equal(pick('본문 문단이다.').style, '바탕글');
    assert.equal(pick('본문 문단이다.').head, 'None');
    assert.equal(pick('첫째 항목').head, 'Bullet');
    assert.equal(pick('둘째 항목').head, 'Bullet');
    assert.equal(pick('하나').head, 'Number');
    assert.equal(pick('둘').head, 'Number');
    assert.deepEqual(rows.filter((row) => row.text).map((row) => row.text),
      ['사업 개요', '본문 문단이다.', '첫째 항목', '둘째 항목', '하나', '둘', '추진 일정']);
    assert.equal(rows[0].text, '사업 개요', '빈 새 문서의 첫 문단부터 채운다');
    const table = rows.findIndex((row) => row.controls > 0 && !row.text && rows.indexOf(row) > 0);
    assert.ok(table > rows.indexOf(pick('둘')) && table < rows.indexOf(pick('추진 일정')), '표는 번호 목록과 다음 제목 사이');
    assert.equal(d.cellText(table, 0), '구분');
    assert.equal(d.cellText(table, 3), '6개월');
    assert.equal(d.pageCount(), 2, '쪽 나누기 뒤 둘째 쪽');
    assert.match(d.pageText(1), /추진 일정/);
    assert.doesNotMatch(d.pageText(0), /추진 일정/);
    assert.deepEqual(proposal.location, { section: 0, paragraph: 0, position: 'end', endParagraph: rows.indexOf(pick('추진 일정')) });

    d.undo();
    assert.deepEqual(d.snapshot(), before);
  });

  await t.test('번호 목록은 블록마다 1 부터 세고 개요 번호와 섞이지 않는다', async () => {
    const d = await openBlankDocument();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'heading', level: 1, text: '가' }, { type: 'numbered', items: ['a', 'b'] },
      { type: 'heading', level: 1, text: '나' }, { type: 'numbered', items: ['c'] },
    ] })).apply();
    assert.equal(d.pageText(0).replace(/\s/g, ''), '가1.a2.b나1.c');
  });

  await t.test('제목은 기본으로 번호 없이 개요 스타일만 쓰고 get_outline 에 남는다', async () => {
    const d = await openBlankDocument();
    const before = d.snapshot();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'heading', level: 1, text: '1. 목적' }, { type: 'heading', level: 1, text: '2. 범위' },
      { type: 'heading', level: 2, text: '가. 대상' }, { type: 'paragraph', text: '본문' },
    ] })).apply();
    assert.equal(d.transactions(), 1);
    assert.equal(d.pageText(0), '1. 목적2. 범위가. 대상본문');
    assert.deepEqual(d.paragraphs().map((row) => [row.style, row.head]),
      [['개요 1', 'None'], ['개요 1', 'None'], ['개요 2', 'None'], ['바탕글', 'None']]);
    const outline = executeReadTool(d.host, { id: 'o', name: 'get_outline', input: {} }, 'b');
    assert.match(outline.content, /"level":1,"number":"","title":"1\. 목적","page":1,"section":0,"paragraph":0/);
    assert.match(outline.content, /"level":2,"number":"","title":"가\. 대상","page":1,"section":0,"paragraph":2/);
    assert.doesNotMatch(outline.content, /"title":"본문"/);
    d.undo();
    assert.deepEqual(d.snapshot(), before);
  });

  await t.test('본문과 같아 보이는 개요 스타일은 수준별로 크기·굵기·위 간격이 달라지고 undo 한 번에 돌아온다', async () => {
    const d = await openBlankDocument();
    const before = d.snapshot();
    const style = (id: number) => JSON.parse(d.doc.getStyleDetail(id));
    const styleBefore = [2, 3, 4].map(style);
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'heading', level: 1, text: '장' }, { type: 'heading', level: 2, text: '절' },
      { type: 'heading', level: 3, text: '항' }, { type: 'table', rows: [['칸']] },
      { type: 'paragraph', text: '본문' },
    ] })).apply();
    const look = (paragraph: number) => {
      const char = JSON.parse(d.doc.getCharPropertiesAt(0, paragraph, 0));
      return [char.fontSize, char.bold, JSON.parse(d.doc.getParaPropertiesAt(0, paragraph)).spacingBefore > 0];
    };
    assert.deepEqual([0, 1, 2].map(look), [[1600, true, true], [1300, true, true], [1100, true, true]]);
    const body = d.paragraphs().findIndex((row) => row.text === '본문');
    assert.deepEqual(look(body), [1000, false, true], '표 뒤 본문은 위를 띄운다');
    const cell = JSON.parse(d.doc.getCellCharPropertiesAt(0, d.paragraphs().findIndex((row, i) => i > 2 && row.controls > 0), 0, 0, 0, 0));
    assert.deepEqual([cell.fontSize, cell.bold], [1000, false], '제목 뒤 표는 제목 모양을 물려받지 않는다');
    d.undo();
    assert.deepEqual(d.snapshot(), before);
    assert.deepEqual([2, 3, 4].map(style), styleBefore);
  });

  await t.test('이미 다른 모양의 개요 스타일은 그대로 두고, 쓰는 중인 스타일은 새 제목에만 모양을 준다', async () => {
    const d = await openBlankDocument();
    d.doc.updateStyleShapes(2, JSON.stringify({ fontSize: 2000 }), '');
    d.doc.insertText(0, 0, 0, '기존 개요 문단');
    d.doc.applyStyle(0, 0, 3);
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'heading', level: 1, text: '장' }, { type: 'heading', level: 2, text: '절' },
    ] })).apply();
    const char = (paragraph: number) => JSON.parse(d.doc.getCharPropertiesAt(0, paragraph, 0));
    assert.deepEqual([char(0).fontSize, char(0).bold], [1000, false], '원래 있던 개요 2 문단');
    assert.deepEqual([char(1).fontSize, char(1).bold], [2000, false], '이미 큰 개요 1');
    assert.deepEqual([char(2).fontSize, char(2).bold], [1300, true]);
    assert.equal(JSON.parse(d.doc.getStyleDetail(3)).charProps.fontSize, 1000);
  });

  await t.test('표 칸은 왼쪽, 머리 행은 가운데 굵게, align 은 열마다', async () => {
    const d = await openBlankDocument();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'table', rows: [['구분', '기간'], ['설계', '7 ~ 8개월']], header: true, align: ['left', 'right'] },
      { type: 'table', rows: [['', '값']] },
    ] })).apply();
    // 문서 첫 문단에는 구역·단 정의가 앞서 있어 표의 컨트롤 번호가 0 이 아니다.
    const tables = d.paragraphs().flatMap((row, i) => Array.from({ length: row.controls }, (_, control) => control)
      .filter((control) => { try { d.doc.getTableDimensions(0, i, control); return true; } catch { return false; } })
      .map((control) => [i, control]));
    const align = ([paragraph, control]: number[], cell: number) =>
      JSON.parse(d.doc.getCellParaPropertiesAt(0, paragraph, control, cell, 0)).alignment;
    assert.deepEqual([0, 1, 2, 3].map((cell) => align(tables[0], cell)), ['center', 'center', 'left', 'right']);
    assert.deepEqual([0, 1].map((cell) => align(tables[1], cell)), ['left', 'left']);
    assert.throws(() => prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'table', rows: [['a', 'b']], align: ['left'] },
    ] })), refused(/one entry per column/));
  });

  await t.test('set_style_format: 본문 크기·글꼴을 바꾸면 파생 모양까지 따르고 직접 준 값은 남는다', async () => {
    const d = await openBlankDocument();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'heading', level: 2, text: '절' }, { type: 'paragraph', text: '본문 문단' },
      { type: 'table', rows: [['머리'], ['칸']], header: true },
      { type: 'numbered', items: ['항목'] },
    ] })).apply();
    const before = d.snapshot();
    const style = (input: unknown) => prepareWrite(d.host, { id: 's', name: 'set_style_format', input });
    await style({ style: '바탕글', fontSize: 11, fontName: '함초롬돋움', lineSpacing: 180, alignment: 'left' }).apply();
    const at = (text: string) => d.paragraphs().findIndex((row) => row.text === text);
    const char = (paragraph: number) => JSON.parse(d.doc.getCharPropertiesAt(0, paragraph, 0));
    const para = (paragraph: number) => JSON.parse(d.doc.getParaPropertiesAt(0, paragraph));
    for (const text of ['본문 문단', '항목']) {
      assert.deepEqual([char(at(text)).fontSize, char(at(text)).fontFamily], [1100, '함초롬돋움'], text);
      assert.deepEqual([para(at(text)).lineSpacing, para(at(text)).alignment], [180, 'left'], text);
    }
    assert.equal(char(at('절')).fontSize, 1400, '개요 2 제목은 본문보다 3pt 큰 크기로 따라간다');
    const table = d.paragraphs().findIndex((row, i) => i > 1 && row.controls > 0);
    const cellChar = (cell: number) => JSON.parse(d.doc.getCellCharPropertiesAt(0, table, 0, cell, 0, 0));
    const cellPara = (cell: number) => JSON.parse(d.doc.getCellParaPropertiesAt(0, table, 0, cell, 0));
    assert.deepEqual([cellChar(0).fontSize, cellChar(0).bold], [1100, true], '굵은 머리 칸도 크기를 따른다');
    assert.equal(cellChar(1).fontSize, 1100);
    assert.deepEqual([cellPara(0).alignment, cellPara(1).alignment, cellPara(1).lineSpacing], ['center', 'left', 180]);
    d.undo();
    assert.deepEqual(d.snapshot(), before);
    assert.equal(cellChar(0).fontSize, 1000);

    await style({ style: 'Outline 2', fontSize: 14, spaceAfter: 6 }).apply();
    assert.equal(char(at('절')).fontSize, 14 * 100, '번호 끈 제목도 따른다');
    assert.ok(para(at('절')).spacingAfter > 0);
    assert.equal(char(at('본문 문단')).fontSize, 1000);
    assert.throws(() => style({ style: '바탕글' }), refused(/at least one/));
    assert.throws(() => style({ style: '없는 스타일', bold: true }), refused(/No style named/));
  });

  await t.test('제목은 다음 문단과 함께 두고 본문은 두지 않는다', async () => {
    const d = await openBlankDocument();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'heading', level: 2, text: '절' }, { type: 'paragraph', text: '본문' },
      { type: 'heading', level: 2, text: '다음 절' }, { type: 'table', rows: [['칸']] },
    ] })).apply();
    const keep = (text: string) => JSON.parse(d.doc.getParaPropertiesAt(0, d.paragraphs().findIndex((row) => row.text === text))).keepWithNext;
    assert.deepEqual(['절', '본문', '다음 절'].map(keep), [true, false, true]);
  });

  await t.test('제목 크기는 본문보다 크고, 본문 크기를 바꾸면 따라간다', async () => {
    const d = await openBlankDocument();
    const blocks = [1, 2, 3, 4].map((level) => ({ type: 'heading', level, text: `제목${level}` }));
    await prepareWrite(d.host, { id: 's', name: 'set_style_format', input: { style: '바탕글', fontSize: 12 } }).apply();
    await prepareWrite(d.host, call({ position: 'end', blocks })).apply();
    const sizes = () => [1, 2, 3, 4].map((level) => JSON.parse(d.doc.getCharPropertiesAt(
      0, d.paragraphs().findIndex((row) => row.text === `제목${level}`), 0)).fontSize / 100);
    assert.deepEqual(sizes(), [18, 15, 13, 13]);
    await prepareWrite(d.host, { id: 's', name: 'set_style_format', input: { style: '바탕글', fontSize: 14 } }).apply();
    assert.deepEqual(sizes(), [20, 17, 15, 15]);
  });

  await t.test('달라 보여도 본문보다 크지 않은 제목 스타일은 크기만 키운다', async () => {
    const d = await openBlankDocument();
    d.doc.updateStyleShapes(2, JSON.stringify({ textColor: '#0000ff' }), '');
    await prepareWrite(d.host, call({ position: 'end', blocks: [{ type: 'heading', level: 1, text: '장' }] })).apply();
    const char = JSON.parse(d.doc.getCharPropertiesAt(0, 0, 0));
    assert.deepEqual([char.fontSize, char.bold, char.textColor], [1600, false, '#0000ff']);
  });

  await t.test('표 바로 뒤의 문단은 위를 띄운다(같은 호출이든 다음 호출이든)', async () => {
    const d = await openBlankDocument();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'paragraph', text: '앞' }, { type: 'table', rows: [['가']] }, { type: 'paragraph', text: '뒤' },
      { type: 'paragraph', text: '그 뒤' }, { type: 'table', rows: [['나']] },
    ] })).apply();
    await prepareWrite(d.host, call({ position: 'end', blocks: [{ type: 'paragraph', text: '다음 호출' }] })).apply();
    const before = (text: string) => JSON.parse(d.doc.getParaPropertiesAt(0, d.paragraphs().findIndex((row) => row.text === text))).spacingBeforeRaw;
    assert.deepEqual(['앞', '뒤', '그 뒤', '다음 호출'].map(before), [0, 2000, 0, 2000]);
  });

  await t.test('새 표: 행 단위 쪽 나눔(행 한가운데서 안 자름)·머리 행 반복·쪽 영역 제한·아래 여백, 열 너비는 글 길이로', async () => {
    const d = await openBlankDocument();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'table', header: true, rows: [['대상', '기대 효과'], ['이용자', '회원증 하나로 스무 개 도서관을 이용합니다']] },
      { type: 'table', rows: [['가', '나']] },
    ] })).apply();
    const tables = d.paragraphs().flatMap((row, i) => Array.from({ length: row.controls }, (_, control) => control)
      .filter((control) => { try { d.doc.getTableDimensions(0, i, control); return true; } catch { return false; } })
      .map((control) => [i, control]));
    const look = ([paragraph, control]: number[]) => {
      const props = JSON.parse(d.doc.getTableProperties(0, paragraph, control));
      return [props.pageBreak, props.repeatHeader, props.restrictInPage, props.outerBottom];
    };
    assert.deepEqual(look(tables[0]), [1, true, true, 1000]);
    assert.deepEqual(look(tables[1]), [1, false, true, 1000]);
    const cell = ([paragraph, control]: number[], index: number) =>
      JSON.parse(d.doc.getCellProperties(0, paragraph, control, index));
    assert.deepEqual([0, 1, 2, 3].map((index) => cell(tables[0], index).isHeader), [true, true, false, false]);
    // 긴 글 열이 넓다. 글이 짧은 표는 열이 같다.
    const [short, long] = [cell(tables[0], 0).width, cell(tables[0], 1).width];
    assert.ok(long > short * 3, `${short} ${long}`);
    assert.ok(Math.abs(cell(tables[1], 0).width - cell(tables[1], 1).width) <= 1);
  });

  await t.test('columnWidths 는 표 너비를 지키며 열 비율을 나눈다 — 넣을 때와 set_cell_size 로', async () => {
    const d = await openBlankDocument();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'table', rows: [['a', 'b', 'c'], ['d', 'e', 'f']], columnWidths: [1, 3, 1] },
      { type: 'table', rows: [['g', 'h']] },
    ] })).apply();
    const tables = d.paragraphs().flatMap((row, i) => Array.from({ length: row.controls }, (_, control) => control)
      .filter((control) => { try { d.doc.getTableDimensions(0, i, control); return true; } catch { return false; } })
      .map((control) => [i, control]));
    const widths = ([paragraph, control]: number[], count: number) => Array.from({ length: count }, (_, cell) =>
      JSON.parse(d.doc.getCellProperties(0, paragraph, control, cell)).width as number);
    const first = widths(tables[0], 6);
    const total = first[0] + first[1] + first[2];
    assert.ok(Math.abs(first[1] - total * 0.6) <= 1 && Math.abs(first[0] - total * 0.2) <= 1);
    assert.deepEqual(first.slice(3), first.slice(0, 3));

    const size = (input: unknown) => prepareWrite(d.host, { id: 'c', name: 'set_cell_size', input });
    const second = widths(tables[1], 2);
    await size({ table: 2, columnWidths: [1, 4] }).apply();
    const next = widths(tables[1], 2);
    assert.equal(next[0] + next[1], second[0] + second[1]);
    assert.ok(Math.abs(next[1] - next[0] * 4) <= 4);
    await size({ table: 1, column: 3, columnWidthMm: 50 }).apply();
    assert.deepEqual([widths(tables[0], 6)[2], widths(tables[0], 6)[5]], [14173, 14173]);
    assert.throws(() => size({ table: 3, columnWidths: [1] }), refused(/no table 3/));
    assert.throws(() => size({ table: 2, columnWidths: [1] }), refused(/has 2/));
    assert.throws(() => size({ columnWidths: [1, 1] }), refused(/find or with table/));
  });

  const tablesOf = (d: Awaited<ReturnType<typeof openBlankDocument>>) => d.paragraphs()
    .flatMap((row, i) => Array.from({ length: row.controls }, (_, control) => control)
      .filter((control) => { try { d.doc.getTableDimensions(0, i, control); return true; } catch { return false; } })
      .map((control) => [i, control]));
  const firstRow = (d: Awaited<ReturnType<typeof openBlankDocument>>, [paragraph, control]: number[], count: number) =>
    Array.from({ length: count }, (_, cell) =>
      JSON.parse(d.doc.getCellProperties(0, paragraph, control, cell)).width as number);

  await t.test('열 너비: 라벨·숫자 열은 한 줄 폭, 긴 글 열이 넓고, 좁게 준 라벨 열은 넓힌다', async () => {
    const d = await openBlankDocument();
    const rows = [
      ['평가 부문', '평가 내용', '배점', '대응 절'],
      ['사업 이해도', '사업 배경·목적과 현황 분석의 정확성을 평가한다', '10', '1.1, 1.2, 1.3'],
      ['지원', '하자보수 체계, 교육·기술 이전 계획의 적정성', '5', '7.1, 7.2'],
    ];
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'table', rows, header: true },
      { type: 'table', rows, header: true, columnWidths: [1, 10, 1, 1] },
    ] })).apply();
    const [auto, given] = tablesOf(d);
    const [label, long, score, sections] = firstRow(d, auto, 4);
    assert.ok(long > label && long > sections && score < sections && score < label, `${[label, long, score, sections]}`);
    // 한 줄 폭: 라벨 글은 반각 11칸(500씩) + 칸 안 여백.
    assert.ok(label >= 11 * 500 + 1020, `${label}`);
    const widths = firstRow(d, given, 4);
    assert.equal(widths.reduce((a, b) => a + b, 0), label + long + score + sections, '표 너비는 그대로');
    assert.ok(widths[0] >= 11 * 500 + 1020 && widths[1] > widths[0], `${widths}`);
    // 수량 열은 오른쪽, 절 번호 목록은 왼쪽(머리 행은 가운데).
    const align = (cell: number) =>
      JSON.parse(d.doc.getCellParaPropertiesAt(0, auto[0], auto[1], cell, 0)).alignment;
    assert.deepEqual([align(2), align(6), align(7)], ['center', 'right', 'left']);
  });

  await t.test('열 너비: 요구사항 번호(SFR-01) 열은 긴 글 열이 많아도 꺾이지 않는다', async () => {
    const d = await openBlankDocument();
    const prose = '현행 업무 절차를 분석하고 이용자 요구를 반영하여 통합 관리 기능을 구현하며 변경 이력을 보관한다';
    const rows = [
      ['번호', '요구사항 명칭', '요구사항 세부내용', '산출물', '비고 및 대응 방안'],
      ...['SFR-01', 'SFR-02', 'SFR-10', 'NFR_03.1', 'ISR-004'].map((code, i) =>
        [code, `통합 관리 기능 ${i}`, prose, `${prose.slice(0, 20)} 보고서`, prose]),
    ];
    await prepareWrite(d.host, call({ position: 'end', blocks: [{ type: 'table', rows, header: true }] })).apply();
    const [table] = tablesOf(d);
    const widths = firstRow(d, table, 5);
    const total = widths.reduce((a, b) => a + b, 0);
    // 가장 긴 코드(NFR_03.1, 8자·대문자)가 한 줄에 드는 폭: 반각 8칸 이상(500씩) + 칸 안 여백.
    assert.ok(widths[0] >= 8 * 500 + 1020, `${widths}`);
    assert.ok(widths[0] < total / 4, `번호 열이 지나치게 넓다: ${widths}`);
    // 엔진이 그린 결과에서도 코드가 한 줄(한 글 조각)로 나온다.
    const texts = (JSON.parse(d.doc.getPageTextLayout(0)).runs as Array<{ text: string }>).map((run) => run.text);
    for (const code of ['SFR-01', 'SFR-02', 'SFR-10', 'NFR_03.1', 'ISR-004']) {
      assert.ok(texts.includes(code), `${code} 이(가) 쪼개졌다: ${texts.filter((x) => /[A-Z]{3}/.test(x))}`);
    }
    // 열이 너무 많아 모든 최소 폭이 안 들어가도 코드 열은 지키고, 줄어드는 것은 다른 열이다.
    const wide = rows.map((row, r) => [...row, ...row.slice(1).map((cell) => `${r ? '추가 ' : ''}${cell}`)]);
    await prepareWrite(d.host, call({ position: 'end', blocks: [{ type: 'table', rows: wide, header: true }] })).apply();
    const crowded = firstRow(d, tablesOf(d)[1], 9);
    assert.ok(crowded[0] >= 8 * 500 + 1020, `${crowded}`);
    assert.ok(crowded.slice(1).every((width) => width <= crowded[0]), `긴 글 열이 코드 열보다 넓다: ${crowded}`);
  });

  await t.test('표 뒤 제목: 표 아래 바깥 여백을 제목 위 간격만큼 넓힌다', async () => {
    const d = await openBlankDocument();
    const table = { type: 'table', rows: [['a', 'b']] };
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      table, { type: 'heading', level: 1, text: '새 절' }, table, { type: 'paragraph', text: '이어지는 글' }, table,
    ] })).apply();
    const gap = (index: number) => {
      const [paragraph, control] = tablesOf(d)[index];
      return JSON.parse(d.doc.getTableProperties(0, paragraph, control)).outerBottom as number;
    };
    assert.deepEqual([gap(0), gap(1), gap(2)], [1600, 1000, 1000]);
    // 이미 있는 표 뒤에 제목을 넣어도 같다.
    await prepareWrite(d.host, call({ position: 'end', blocks: [{ type: 'heading', level: 2, text: '다음 절' }] })).apply();
    assert.equal(gap(2), 1200, '표 뒤 빈 문단에 쓴 제목도 표 바로 뒤다');
  });

  await t.test('format_paragraph 는 문단 앞에서 쪽 나눔과 다음 문단과 함께를 켜고 끈다', async () => {
    const d = await openBlankDocument();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'paragraph', text: '앞 글' }, { type: 'paragraph', text: '새 쪽 제목' },
    ] })).apply();
    const set = (input: Record<string, unknown>) => prepareWrite(d.host, {
      id: 'f', name: 'format_paragraph', input: { find: '새 쪽 제목', ...input },
    }).apply();
    await set({ pageBreakBefore: true, keepWithNext: true });
    const props = () => JSON.parse(d.doc.getParaPropertiesAt(0, 1));
    assert.deepEqual([props().pageBreakBefore, props().keepWithNext], [true, true]);
    assert.equal(d.pageCount(), 2);
    assert.match(d.pageText(1), /새 쪽 제목/);
    assert.equal(d.paragraphs().length, 2, '쪽 나누기 문단을 넣지 않는다');
    await set({ pageBreakBefore: false });
    assert.equal(d.pageCount(), 1);
  });

  await t.test('autoNumber true 는 개요 번호를 둔다(번호 끈 제목 뒤에서도)', async () => {
    const d = await openBlankDocument();
    const before = d.snapshot();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'heading', level: 1, text: '머리말' },
      { type: 'heading', level: 1, text: '목적', autoNumber: true },
      { type: 'heading', level: 1, text: '범위', autoNumber: true },
    ] })).apply();
    assert.equal(d.pageText(0).replace(/\s/g, ''), '머리말1.목적2.범위');
    assert.deepEqual(d.paragraphs().map((row) => row.head), ['None', 'Outline', 'Outline']);
    d.undo();
    assert.deepEqual(d.snapshot(), before);
  });

  await t.test('after: 지정한 문단 뒤에 넣고 앞 문단의 직접 서식을 물려받지 않는다', async () => {
    const d = await openBlankDocument();
    await prepareWrite(d.host, call({ position: 'end', blocks: [
      { type: 'bullets', items: ['기준 항목'] }, { type: 'paragraph', text: '마지막 문단' },
    ] })).apply();
    d.doc.applyParaFormat(0, 0, JSON.stringify({ alignment: 'center' }));
    d.doc.applyCharFormat(0, 0, 0, 5, JSON.stringify({ bold: true }));
    await prepareWrite(d.host, call({ position: 'after', after: '기준 항목', blocks: [{ type: 'paragraph', text: '끼운 문단' }] })).apply();
    assert.deepEqual(d.paragraphs().map((row) => row.text), ['기준 항목', '끼운 문단', '마지막 문단']);
    assert.equal(d.paragraphs()[1].head, 'None');
    assert.equal(d.paragraphs()[1].bold, false);
  });

  await t.test('start: 문서 맨 앞에 넣고 원래 글은 뒤에 남는다', async () => {
    const d = await openBlankDocument();
    d.doc.insertText(0, 0, 0, '원래 글');
    await prepareWrite(d.host, call({ position: 'start', blocks: [
      { type: 'page_break' }, { type: 'heading', level: 1, text: '앞 제목' },
    ] })).apply();
    assert.deepEqual(d.paragraphs().map((row) => row.text), ['앞 제목', '원래 글']);
    assert.equal(d.pageCount(), 1);
  });

  await t.test('개요·제목 스타일이 없으면 굵고 큰 본문으로 쓰고 note 로 알린다', async () => {
    const d = await openBlankDocument({ hideHeadingStyles: true });
    const proposal = prepareWrite(d.host, call({ position: 'end', blocks: [{ type: 'heading', level: 1, text: '제목' }] }));
    assert.match(proposal.note!, /level 1/);
    await proposal.apply();
    assert.equal(d.paragraphs()[0].style, '바탕글');
    assert.equal(d.paragraphs()[0].bold, true);
  });

  await t.test('상한과 블록 모양이 어긋나면 문서를 건드리기 전에 거절한다', async () => {
    const d = await openBlankDocument();
    const before = d.snapshot();
    const reject = (blocks: unknown[], pattern: RegExp) => assert.throws(
      () => prepareWrite(d.host, call({ position: 'end', blocks })), refused(pattern));
    const paragraph = { type: 'paragraph', text: 'x' };
    reject(Array(201).fill(paragraph), /blocks/);
    reject(Array(16).fill({ type: 'paragraph', text: 'x'.repeat(4000) }), /limit is 60000/);
    reject(Array(6).fill({ type: 'bullets', items: Array(100).fill('') }), /limit is 500/);
    reject([{ type: 'heading', text: '수준 없음' }], /needs level/);
    reject([{ type: 'paragraph', text: 'x', level: 1 }], /does not take level/);
    reject([{ type: 'table', rows: [['a', 'b'], ['c']] }], /same number of cells/);
    reject([{ type: 'paragraph', text: '두\n줄' }], /line breaks/);
    reject([{ type: 'paragraph', text: 'x', style: '없는 스타일' }], /No style named/);
    reject([{ type: 'picture' }], /Invalid input/);
    assert.deepEqual(d.snapshot(), before);
    assert.equal(d.transactions(), 0);
  });
});
