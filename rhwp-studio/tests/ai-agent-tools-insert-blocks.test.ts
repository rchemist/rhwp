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
