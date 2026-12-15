import test from 'node:test';
import assert from 'node:assert/strict';

import { buildFormatState } from '../src/embed/format-state.ts';
import { routeEmbedRequest } from '../src/embed/rpc-router.ts';

// format-state-v1: 캐럿 자리 글자·문단 서식을 호스트용 상태로 묶는다.
// 단위는 호스트 표시 그대로다 — 글자 크기는 pt(HWPUNIT/100), 색은 #RRGGBB.

test('서식 상태는 글자·문단 값을 호스트 단위로 묶는다', () => {
  const state = buildFormatState(
    {
      bold: true, italic: false, underline: true, strikethrough: false,
      fontName: '나눔명조', fontSize: 1050, textColor: '#1D1D1F', shadeColor: '#FFF59D',
    },
    { alignment: 'justify', lineSpacing: 160, headType: 'None' },
    true,
    '바탕글',
  );
  assert.deepEqual(state, {
    schemaVersion: 1,
    hasDocument: true,
    bold: true,
    italic: false,
    underline: true,
    strikethrough: false,
    styleName: '바탕글',
    fontFamily: '나눔명조',
    fontSizePt: 10.5,
    textColor: '#1D1D1F',
    highlightColor: '#FFF59D',
    align: 'justify',
    lineSpacing: 160,
    bullet: false,
    numbering: false,
  });
});

test('서식 상태는 글머리표·번호와 비어 있는 값을 가른다', () => {
  const bullet = buildFormatState({}, { headType: 'Bullet' }, true);
  assert.equal(bullet.bullet, true);
  assert.equal(bullet.numbering, false);
  assert.equal(bullet.fontFamily, null);
  assert.equal(bullet.styleName, null);
  assert.equal(bullet.fontSizePt, null);
  assert.equal(bullet.align, null);

  const empty = buildFormatState(null, null, false);
  assert.equal(empty.hasDocument, false);
  assert.equal(empty.bold, false);
  assert.equal(empty.align, null);
  assert.equal(empty.styleName, null);

  // 어긋난 값은 버리지 않고 비운다(조회 실패가 막대 전체를 깨지 않게).
  const odd = buildFormatState(
    { bold: 1, textColor: 'red', fontSize: NaN },
    { alignment: 'middle' },
    true,
  );
  assert.equal(odd.bold, false);
  assert.equal(odd.textColor, null);
  assert.equal(odd.fontSizePt, null);
  assert.equal(odd.align, null);
});

test('embed router는 automation.formatState를 그대로 돌려준다', async () => {
  const state = buildFormatState({ bold: true }, { alignment: 'left' }, true);
  const handlers = {
    automationFormatState: async () => state,
  };
  assert.deepEqual(
    await routeEmbedRequest('automation.formatState', {}, handlers),
    state,
  );
  // params가 있으면 거절한다(다른 자동화 조회와 같은 엄격함).
  await assert.rejects(() => routeEmbedRequest('automation.formatState', { x: 1 }, handlers));
});
