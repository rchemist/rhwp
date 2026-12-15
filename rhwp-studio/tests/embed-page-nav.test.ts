import test from 'node:test';
import assert from 'node:assert/strict';

import { routeEmbedRequest } from '../src/embed/rpc-router.ts';

// page-nav-v1: 호스트 쪽 목록이 쪽을 눌러 이동한다(page는 0부터).
test('embed router는 automation.gotoPage의 쪽 번호를 검사해 넘긴다', async () => {
  const calls: number[] = [];
  const handlers = {
    automationGotoPage: async (page: number) => {
      calls.push(page);
      return { moved: page < 3 };
    },
  };
  assert.deepEqual(await routeEmbedRequest('automation.gotoPage', { page: 2 }, handlers as never), { moved: true });
  assert.deepEqual(await routeEmbedRequest('automation.gotoPage', { page: 9 }, handlers as never), { moved: false });
  assert.deepEqual(calls, [2, 9]);
  await assert.rejects(() => routeEmbedRequest('automation.gotoPage', { page: -1 }, handlers as never));
  await assert.rejects(() => routeEmbedRequest('automation.gotoPage', { page: 1.5 }, handlers as never));
  await assert.rejects(() => routeEmbedRequest('automation.gotoPage', {}, handlers as never));
  await assert.rejects(() => routeEmbedRequest('automation.gotoPage', { page: 0, x: 1 }, handlers as never));
  assert.deepEqual(calls, [2, 9]);
});
